// .env editing shared by commands that patch a site's environment file.
//
// A .env is read as the CMS reads it (vlucas/phpdotenv): line by line, a line
// ending with \r\n, \n or a bare \r, and an assignment name of letters,
// digits, `_` and `.` (`NOTES.VALUE` too), optionally `export`ed, with spaces
// around `=`. A value in single or double quotes runs to its closing quote,
// over as many lines as it takes (a PEM key), so a line inside it that looks
// like an assignment is part of that value, never one of its own. An unquoted
// value, or one whose quote never closes, ends with its line. Line endings are
// kept as they are.

const ASSIGNMENT_START = /^[ \t]*(?:export[ \t]+)?([A-Za-z0-9_.]+)[ \t]*=[ \t]*/u;

// The top-level assignments of `source`, in order: { name, value, start, end }
// where `start`..`end` is the assignment's whole text (its line ending not
// included) and `value` has its quotes removed.
export function dotenvAssignments(source) {
  const assignments = [];
  let lineStart = 0;
  while (lineStart <= source.length) {
    const lineEnd = endOfLine(source, lineStart);
    const match = ASSIGNMENT_START.exec(source.slice(lineStart, lineEnd));
    if (!match) {
      lineStart = nextLine(source, lineEnd);
      continue;
    }
    const valueStart = lineStart + match[0].length;
    const quote = source[valueStart];
    let end = lineEnd;
    let value = source.slice(valueStart, lineEnd).trimEnd();
    if (quote === "'" || quote === '"') {
      const close = closingQuote(source, valueStart + 1, quote);
      if (close !== -1) {
        value = source.slice(valueStart + 1, close);
        end = endOfLine(source, close);
      }
    }
    assignments.push({ name: match[1], value, start: lineStart, end });
    lineStart = nextLine(source, end);
  }
  return assignments;
}

// Each name's value as the CMS loads it: its loader is immutable (Bedrock's
// config/application.php), so a name's first assignment wins.
export function parseDotenv(source) {
  const env = {};
  for (const { name, value } of dotenvAssignments(source)) {
    if (!Object.hasOwn(env, name)) env[name] = value;
  }
  return env;
}

// Whether `source` assigns `key` at the top level.
export function hasAssignment(source, key) {
  return dotenvAssignments(source).some(({ name }) => name === key);
}

// Whether `source` is a .env gq can stand on: at least one assignment, no
// unquoted value with whitespace in it (phpdotenv refuses one, so
// `Error=Permission denied` isn't a .env), and no line outside an assignment
// but blank lines and comments. Anything else (an error page, "Permission
// denied") is never taken for a .env, so nothing is ever written over it.
export function isParseableDotenv(source) {
  if (typeof source !== "string") return false;
  const assignments = dotenvAssignments(source);
  if (assignments.length === 0) return false;
  for (const { start, end } of assignments) {
    const text = source.slice(start, end);
    const value = text.slice(ASSIGNMENT_START.exec(text)[0].length);
    if (value.startsWith("'") || value.startsWith('"')) continue;
    if (/\s/u.test(value.replace(/\s+#.*$/u, "").trimEnd())) return false;
  }
  let cursor = 0;
  for (const { start, end } of [...assignments, { start: source.length, end: source.length }]) {
    const between = source.slice(cursor, start);
    if (between.split(/\r\n|\n|\r/u).some((line) => line.trim() && !line.trim().startsWith("#"))) {
      return false;
    }
    cursor = end;
  }
  return true;
}

// Sets each key in place (or appends it as a line of its own, with the file's
// own line ending), leaving every other line — salts, comments,
// WP_SITEURL="${WP_HOME}/wp", quoted values over several lines — as it is.
// Every top-level assignment of a key is set, so an `export`ed, spaced or
// repeated one never keeps an old value.
export function applyEnv(source, values) {
  let output = source;
  const changed = [];
  const ending = lineEnding(source);
  for (const [key, value] of Object.entries(values)) {
    const line = `${key}='${value}'`;
    const spans = dotenvAssignments(output).filter(({ name }) => name === key);
    if (spans.length === 0) {
      const body = output.replace(/(?:\r\n|\n|\r)*$/u, "");
      output = `${body}${body ? ending : ""}${line}${ending}`;
      changed.push(key);
      continue;
    }
    const stale = spans.filter((span) => span.value !== value);
    if (stale.length === 0) continue;
    // Last first, so the earlier spans' offsets still hold.
    for (const { start, end } of stale.reverse()) {
      output = `${output.slice(0, start)}${line}${output.slice(end)}`;
    }
    changed.push(key);
  }
  return { output, changed };
}

export const REDACTED_VALUE = "[redacted]";

// A variable name gq may print: a conventional one, upper-case words joined by
// `_` or `.` (NOTES.VALUE too), or one word of at most 8 characters (DEBUG).
// Anything else the CMS would accept as a name (lower case, a JWT, a run of
// base64 ending in `=`) may be a secret, so it's never shown.
const CONVENTIONAL_NAME = /^[A-Z][A-Z0-9]*(?:[_.][A-Z0-9]+)*$/u;

function isPrintableName(name) {
  return CONVENTIONAL_NAME.test(name) && (/[_.]/u.test(name) || name.length <= 8);
}

// Whether a JSON property's name beside a .env may be printed: a variable
// name gq would print, or a short lower-case field name (`content`, `data`).
export function printableName(name) {
  const text = String(name);
  return isPrintableName(text) || /^[a-z][a-z_]{0,23}$/u.test(text);
}

// `source` as names only: `NAME=[redacted]` for each top-level assignment
// whose name may be printed, one per line, and nothing else — no value, no
// comment, no line that isn't an assignment.
export function dotenvNamesOnly(source) {
  return dotenvAssignments(source)
    .filter(({ name }) => isPrintableName(name))
    .map(({ name }) => `${name}=${REDACTED_VALUE}`)
    .join("\n");
}

// The first line ending `source` uses, else \n.
function lineEnding(source) {
  return /\r\n|\n|\r/u.exec(source)?.[0] ?? "\n";
}

// The end of the line starting at `from`, before its ending (\r\n, \n or \r).
function endOfLine(source, from) {
  const match = /\r\n|\n|\r/gu;
  match.lastIndex = from;
  const found = match.exec(source);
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
