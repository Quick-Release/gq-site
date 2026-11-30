// .env editing shared by commands that patch a site's environment file.

export function parseDotenv(source) {
  const env = {};
  for (const line of source.split("\n")) {
    const match = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/u.exec(line);
    if (!match) continue;
    env[match[1]] = match[2].replace(/^(['"])(.*)\1$/u, "$2");
  }
  return env;
}

// Every assignment of `key`, however written: indented, `export`ed, with
// spaces around `=`, or repeated.
function assignmentsOf(key) {
  return new RegExp(`^[ \\t]*(?:export[ \\t]+)?${key}[ \\t]*=.*$`, "gmu");
}

// Whether `source` assigns `key` at all.
export function hasAssignment(source, key) {
  return assignmentsOf(key).test(source);
}

// Sets each key in place (or appends it), leaving every other line — salts,
// comments, WP_SITEURL="${WP_HOME}/wp" — as it is. Every assignment of a key
// is set, so an `export`ed, spaced or repeated one never keeps an old value.
export function applyEnv(source, values) {
  let output = source;
  const changed = [];
  for (const [key, value] of Object.entries(values)) {
    const line = `${key}='${value}'`;
    let found = false;
    let differs = false;
    const next = output.replace(assignmentsOf(key), (match) => {
      found = true;
      if (match === line || parseDotenv(match)[key] === value) return match;
      differs = true;
      return line;
    });
    if (!found) {
      output = `${output.replace(/\n*$/u, "\n")}${line}\n`;
      changed.push(key);
    } else if (differs) {
      output = next;
      changed.push(key);
    }
  }
  return { output, changed };
}
