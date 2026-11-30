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
  "gq couldn't read the Ploi site's .env as one it may edit (only NAME=value lines, `#` comments and blank lines), so it didn't change it: fix the .env by hand in Ploi, then re-run.";

const ASSIGNMENT = /^(?:export[ \t]+)?([A-Z][A-Z0-9_]*)=/u;
const TRAILER = /^(?:[ \t]+#.*)?[ \t]*$/u;

// `source` read in the strict form: { strict, assignments } where each
// assignment is { name, value, start, end } (`start`..`end` its whole text,
// its line ending excluded; `value` as the CMS reads it). `strict` is false
// when any line falls outside the form; such lines are skipped.
export function readDotenv(source) {
  const assignments = [];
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
      lineStart = nextLine(source, lineEnd);
      continue;
    }
    assignments.push({
      name: match[1],
      value: assignment.value,
      start: lineStart,
      end: assignment.end,
    });
    lineStart = nextLine(source, assignment.end);
  }
  return { strict, assignments };
}

// A value starting at `from` on the line ending at `lineEnd`: { value, end }
// (`end` where its assignment's text ends), or null outside the strict form.
function readValue(source, from, lineEnd) {
  const quote = source[from];
  if (quote === "'" || quote === '"') {
    const close = closingQuote(source, from + 1, quote);
    if (close === -1) return null;
    const end = endOfLine(source, close);
    if (!TRAILER.test(source.slice(close + 1, end))) return null;
    const raw = source.slice(from + 1, close);
    return { value: quote === '"' ? unescapeDouble(raw) : raw, end };
  }
  const match = /^([^\s#'"]*)/u.exec(source.slice(from, lineEnd));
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

// Sets each key to its value, every assignment of it (exported or repeated),
// or appends it as a line of its own, after any trailing blank lines and with
// the file's own line ending; every other line is kept as it is. Refuses a
// .env outside the strict form, and a value it couldn't write as one quoted
// line; then reads its own result back and refuses unless each key now has
// exactly its value.
export function applyEnv(source, values) {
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
    const stale = spans.filter((span) => span.value !== value);
    if (stale.length === 0) continue;
    // Last first, so the earlier spans' offsets still hold.
    for (const { start, end } of [...stale].reverse()) {
      output = `${output.slice(0, start)}${line}${output.slice(end)}`;
    }
    changed.push(key);
  }
  const written = readDotenv(output);
  const effective = parseDotenv(output);
  if (!written.strict || Object.entries(values).some(([key, value]) => effective[key] !== value)) {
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

function unescapeDouble(raw) {
  return raw.replace(
    /\\(["\\nrt$])/gu,
    (_, character) => ({ n: "\n", r: "\r", t: "\t" })[character] ?? character,
  );
}
