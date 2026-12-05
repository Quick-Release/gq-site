// .env reading and editing shared by the commands that patch a Site's
// environment file.
//
// gq edits a .env only in a strict, default-deny form. Every line is one of:
// blank; a `#` comment; or `NAME=value`, optionally `export`ed, where NAME is
// `[A-Z][A-Z0-9_]*` and there is no space around `=`. A value is unquoted
// (no space, `#` or quote), or single- or double-quoted and closed, on its line
// or, for a quoted value over several lines (a PEM key), on a later one. A
// value may be followed by spaces and a `# comment`. Lines end with \r\n, \n
// or a bare \r, and their endings are kept. A .env with any other line (spaces
// around `=`, an indented or dotted name, an unclosed quote, text that isn't
// an assignment) is never edited: the operator fixes it by hand.
//
// A value is read as the CMS's loader (phpdotenv, immutable) reads it: an
// inline ` # comment` after an unquoted value is dropped, and when a name is
// assigned twice in the file the later assignment wins.

export const NOT_EDITABLE_ENV =
  "gq won't edit this .env (it edits only NAME=value lines, `#` comments and blank lines), so it didn't change it: fix the .env by hand, then re-run.";

const ASSIGNMENT = /^(?:export[ \t]+)?([A-Z][A-Z0-9_]*)=/u;
// What may follow a value on its line: spaces, then perhaps a `# comment`.
// phpdotenv reads a quote in it as part of the comment (a `#` before any `="`
// never starts a value over several lines).
const TRAILER = /^(?:[ \t]+#.*)?[ \t]*$/u;
// A line outside the strict form that the CMS may still load.
const LENIENT_ASSIGNMENT = /^[ \t]*(?:export[ \t]+)?([A-Za-z0-9_.]+)[ \t]*=[ \t]*(.*)$/u;

// A lenient line's value: its quotes, or an unquoted one's ` # comment`,
// removed.
function lenientValue(text) {
  const quoted = /^(['"])(.*?)\1/u.exec(text);
  if (quoted) return quoted[2];
  return text.replace(/[ \t]+#.*$/u, "").trim();
}

// `source` read: { strict, assignments } where each assignment is
// { name, value, start, end } (`start`..`end` its whole text, its line ending
// excluded; `value` as the CMS reads it). `strict` is false when any line
// falls outside the strict form. Such a line is still read, as leniently as
// the CMS reads it (spaces around `=`, an indented name), so a reader sees
// every value the CMS loads; but a .env that has one is never edited.
export function readDotenv(source) {
  const assignments = [];
  // The values so far, for `${NAME}` in a later double-quoted value.
  const loaded = {};
  let strict = true;
  let lineStart = 0;
  while (lineStart <= source.length) {
    const lineEnd = endOfLine(source, lineStart);
    const line = source.slice(lineStart, lineEnd);
    if (!line.trim() || /^[ \t]*#/u.test(line)) {
      lineStart = nextLine(source, lineEnd);
      continue;
    }
    const match = ASSIGNMENT.exec(line);
    const assignment = match && readValue(source, lineStart + match[0].length, lineEnd);
    if (!assignment) {
      strict = false;
      const lenient = LENIENT_ASSIGNMENT.exec(line);
      if (lenient) {
        assignments.push({
          name: lenient[1],
          value: lenientValue(lenient[2]),
          start: lineStart,
          end: lineEnd,
        });
      }
      lineStart = nextLine(source, lineEnd);
      continue;
    }
    // A `${NAME}` resolves only from a name assigned above it; phpdotenv keeps
    // an unknown one literal (or takes the server's), so it's refused.
    const unknown =
      assignment.interpolated &&
      [...assignment.value.matchAll(/\$\{([A-Z][A-Z0-9_]*)\}/gu)].some(
        ([, name]) => !Object.hasOwn(loaded, name),
      );
    if (unknown) {
      strict = false;
      assignments.push({
        name: match[1],
        value: assignment.value,
        start: lineStart,
        end: assignment.end,
      });
      lineStart = nextLine(source, assignment.end);
      continue;
    }
    const value = assignment.interpolated
      ? assignment.value.replace(/\$\{([A-Z][A-Z0-9_]*)\}/gu, (_, name) => loaded[name])
      : assignment.value;
    loaded[match[1]] = value;
    assignments.push({ name: match[1], value, start: lineStart, end: assignment.end });
    lineStart = nextLine(source, assignment.end);
  }
  return { strict, assignments };
}

// A value starting at `from` on the line ending at `lineEnd`: { value, end }
// (`end` where its assignment's text ends), or null outside the strict form.
//
// phpdotenv (5.7, Lines::process) starts a value over several lines at any
// `="` not after a `#`, and ends it at the next unescaped `"`. So that gq and
// the CMS always read the same spans, a `"` may only open and close a
// double-quoted value, which may span lines (closing at the very end of a
// line) and holds no `\`, and no `$` but in `${NAME}` for a name assigned
// above it (resolved, as the CMS does: WP_SITEURL="${WP_HOME}/wp"); a
// single-quoted value closes on its own line and holds no `"`. Anything else
// is refused (default-deny).
function readValue(source, from, lineEnd) {
  const quote = source[from];
  if (quote === "'" || quote === '"') {
    const close = closingQuote(source, from + 1, quote);
    if (close === -1) return null;
    const raw = source.slice(from + 1, close);
    if (quote === "'" && (close > lineEnd || raw.includes('"'))) return null;
    if (quote === '"' && (raw.includes("\\") || /\$(?!\{[A-Z][A-Z0-9_]*\})/u.test(raw))) {
      return null;
    }
    const end = endOfLine(source, close);
    // phpdotenv 5.7 doesn't see a `"` that starts a line followed by
    // anything as the close of a value over several lines, and reads on; a
    // close at the end of a content line, perhaps with a comment, it sees.
    const opensLine = close > lineEnd && /[\r\n]/u.test(source[close - 1]);
    if (opensLine ? end !== close + 1 : !TRAILER.test(source.slice(close + 1, end))) {
      return null;
    }
    return { value: raw, end, interpolated: quote === '"' };
  }
  const match = /^([^\s#'"]*)/u.exec(source.slice(from, lineEnd));
  // phpdotenv interpolates an unquoted `${NAME}` too, from the process
  // environment first: never edited around.
  if (match[1].includes("${")) return null;
  if (!TRAILER.test(source.slice(from + match[1].length, lineEnd))) return null;
  return { value: match[1], end: lineEnd };
}

// Each name's value as the CMS loads it: the file's last assignment wins.
export function parseDotenv(source) {
  const env = {};
  for (const { name, value } of readDotenv(source).assignments) env[name] = value;
  return env;
}

// Whether `source` assigns `key`.
export function hasAssignment(source, key) {
  return readDotenv(source).assignments.some(({ name }) => name === key);
}

// Whether `source` is a .env gq may edit: in the strict form, with at least
// one assignment. Anything else (an error page, "Permission denied") is never
// written over.
export function isParseableDotenv(source) {
  if (typeof source !== "string") return false;
  const { strict, assignments } = readDotenv(source);
  return strict && assignments.length > 0;
}

// With `literal`, a key's every assignment must be exactly `KEY='value'`:
// any other text is rewritten, even text that resolves to the same value
// (`"${FLAG}"`, which the CMS may resolve from its own environment), and the
// read-back compares that exact text. gq telemetry's own keys are written so.
//
// Sets each key to its value, every assignment of it (exported or repeated),
// or appends it as a line of its own, after any trailing blank lines and with
// the file's own line ending; every other line is kept as it is. Refuses a
// .env outside the strict form, and a value it couldn't write as one quoted
// line; then reads its own result back and refuses unless each key now has
// exactly its value.
export function applyEnv(source, values, { literal = false } = {}) {
  if (source.trim() && !readDotenv(source).strict) throw new Error(NOT_EDITABLE_ENV);
  let output = source;
  const changed = [];
  const ending = lineEnding(source);
  for (const [key, value] of Object.entries(values)) {
    if (!/^[A-Z][A-Z0-9_]*$/u.test(key) || /['\r\n]/u.test(String(value))) {
      throw new Error(`gq can't write ${key} as one quoted .env line.`);
    }
    const line = `${key}='${value}'`;
    const spans = readDotenv(output).assignments.filter(({ name }) => name === key);
    if (spans.length === 0) {
      const separator = output === "" || /(?:\r\n|\n|\r)$/u.test(output) ? "" : ending;
      output = `${output}${separator}${line}${ending}`;
      changed.push(key);
      continue;
    }
    const stale = spans.filter((span) =>
      literal ? output.slice(span.start, span.end) !== line : span.value !== value,
    );
    if (stale.length === 0) continue;
    // Last first, so the earlier spans' offsets still hold.
    for (const { start, end } of [...stale].reverse()) {
      output = `${output.slice(0, start)}${line}${output.slice(end)}`;
    }
    changed.push(key);
  }
  const written = readDotenv(output);
  const effective = parseDotenv(output);
  const exact = ([key, value]) =>
    written.assignments
      .filter(({ name }) => name === key)
      .every(({ start, end }) => output.slice(start, end) === `${key}='${value}'`);
  if (
    !written.strict ||
    Object.entries(values).some(([key, value]) => effective[key] !== value) ||
    (literal && !Object.entries(values).every(exact))
  ) {
    throw new Error(NOT_EDITABLE_ENV);
  }
  return { output, changed };
}

// The first line ending `source` uses, else \n.
function lineEnding(source) {
  return /\r\n|\n|\r/u.exec(source)?.[0] ?? "\n";
}

// The end of the line starting at `from`, before its ending (\r\n, \n or \r).
function endOfLine(source, from) {
  const pattern = /\r\n|\n|\r/gu;
  pattern.lastIndex = from;
  const found = pattern.exec(source);
  return found ? found.index : source.length;
}

// Where the line after the one ending at `lineEnd` starts.
function nextLine(source, lineEnd) {
  if (lineEnd >= source.length) return source.length + 1;
  return source.startsWith("\r\n", lineEnd) ? lineEnd + 2 : lineEnd + 1;
}

// The index of the quote closing a value opened at `from`, or -1. A double-
// quoted value's backslash escapes the next character; a single-quoted one has
// no escapes.
function closingQuote(source, from, quote) {
  for (let index = from; index < source.length; index += 1) {
    if (quote === '"' && source[index] === "\\") index += 1;
    else if (source[index] === quote) return index;
  }
  return -1;
}
