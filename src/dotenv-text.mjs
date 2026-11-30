// .env editing shared by commands that patch a site's environment file.
//
// A .env is read as its top-level assignments, each with the whole span of its
// value: a value in single or double quotes runs to its closing quote, over as
// many lines as it takes (a PEM key), so a line inside it that looks like an
// assignment is part of that value, never one of its own. Indented, `export`ed
// and spaced assignments (`KEY = value`) are read too; an unquoted value, or
// one whose quote never closes, ends with its line.

const ASSIGNMENT_START = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*/u;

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

export function parseDotenv(source) {
  const env = {};
  for (const { name, value } of dotenvAssignments(source)) env[name] = value;
  return env;
}

// Whether `source` assigns `key` at the top level.
export function hasAssignment(source, key) {
  return dotenvAssignments(source).some(({ name }) => name === key);
}

// Sets each key in place (or appends it as a line of its own), leaving every
// other line — salts, comments, WP_SITEURL="${WP_HOME}/wp", quoted values over
// several lines — as it is. Every top-level assignment of a key is set, so an
// `export`ed, spaced or repeated one never keeps an old value.
export function applyEnv(source, values) {
  let output = source;
  const changed = [];
  for (const [key, value] of Object.entries(values)) {
    const line = `${key}='${value}'`;
    const spans = dotenvAssignments(output).filter(({ name }) => name === key);
    if (spans.length === 0) {
      output = `${output.replace(/\n*$/u, "\n")}${line}\n`;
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

// The names whose values a Site's .env may show: configuration, never a
// credential. Every other value is shown as [redacted] (default-deny).
export const PUBLIC_ENV_NAMES = Object.freeze(
  new Set([
    "WP_ENV",
    "WP_ENVIRONMENT_TYPE",
    "WP_HOME",
    "WP_SITEURL",
    "DB_NAME",
    "DB_USER",
    "DB_HOST",
    "DB_PREFIX",
    "GRAPHQL_DEBUG",
    "GRAPHQL_CORS_ORIGINS",
    "GETQUICK_FRONTEND_URL",
    "S3_UPLOADS_BUCKET",
    "S3_UPLOADS_ENDPOINT",
    "S3_UPLOADS_BUCKET_URL",
    "DISABLE_WP_CRON",
    "GQ_TELEMETRY_SITE_ID",
    "GQ_TELEMETRY_URL",
    "GQ_TELEMETRY_KEY_ID",
    "GQ_TELEMETRY_DISABLED",
  ]),
);

export const REDACTED_VALUE = "[redacted]";

// An environment variable's usual name. Any other "name" (a stray line such as
// a base64 key ending in `=`) may itself be a secret, so it is never shown.
const CONVENTIONAL_NAME = /^[A-Z][A-Z0-9_]*$/u;

// `source` with every value masked but those of PUBLIC_ENV_NAMES, kept as
// written. A line that isn't an assignment (a comment, a stray line), or whose
// name isn't a conventional one, is masked whole, unless it is blank; nothing
// a parser can't place is shown.
export function maskDotenv(source) {
  const parts = [];
  let cursor = 0;
  for (const assignment of dotenvAssignments(source)) {
    parts.push(maskLines(source.slice(cursor, assignment.start)));
    const text = source.slice(assignment.start, assignment.end);
    parts.push(
      PUBLIC_ENV_NAMES.has(assignment.name) && isPlainValue(text)
        ? text
        : CONVENTIONAL_NAME.test(assignment.name)
          ? `${assignment.name}=${REDACTED_VALUE}`
          : REDACTED_VALUE,
    );
    cursor = assignment.end;
  }
  parts.push(maskLines(source.slice(cursor)));
  return parts.join("");
}

// A configuration value gq may show: one line, nothing after it, and only the
// characters URLs, hostnames, names and flags use (no `@`, so no
// `user:password@host`; no `#`, `;` or space, so nothing trails it). Anything
// else is masked, even under an allowed name.
const PLAIN_VALUE = /^(?:'[A-Za-z0-9._:/,-]*'|"[A-Za-z0-9._:/,-]*"|[A-Za-z0-9._:/,-]*)[ \t]*$/u;

function isPlainValue(text) {
  if (/[\r\n]/u.test(text)) return false;
  const match = ASSIGNMENT_START.exec(text);
  return Boolean(match) && PLAIN_VALUE.test(text.slice(match[0].length));
}

// Whole lines that aren't assignments: blank ones and line endings kept,
// any other text masked.
function maskLines(text) {
  return text.replace(/[^\r\n]+/gu, (line) => (line.trim() ? REDACTED_VALUE : line));
}

function endOfLine(source, from) {
  const newline = source.indexOf("\n", from);
  const end = newline === -1 ? source.length : newline;
  return end > from && source[end - 1] === "\r" ? end - 1 : end;
}

function nextLine(source, lineEnd) {
  const newline = source.indexOf("\n", lineEnd);
  return newline === -1 ? source.length + 1 : newline + 1;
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
