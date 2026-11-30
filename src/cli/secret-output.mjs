// The output backstop: every secret value a run has read (from Sigillo, GQ
// Platform `ops`) or made (a telemetry seed) is registered, and whatever the
// run writes to its stdout or stderr has every occurrence of it replaced,
// raw or JSON-escaped, whatever surrounds it. It is a backstop, not the
// guarantee: commands still never print provider answers to secret-bearing
// writes, and a Site's .env is printed default-deny (dotenv-text.mjs).
//
// The registry is per run (an AsyncLocalStorage scope that run() opens), so
// in-process runs, as the tests make, never share one.

import { AsyncLocalStorage } from "node:async_hooks";

export const REDACTED = "[redacted]";

// Shorter values (a Sigillo environment's name, "1") would mask ordinary
// words; every secret gq handles is far longer.
const MINIMUM_SECRET_LENGTH = 12;

const scope = new AsyncLocalStorage();

// Configuration a command reads from Sigillo and prints by design (the CI
// broker's URL, an App's ID or slug): named for what it is, never a
// credential. Every other value read is a secret (default-deny).
const PUBLIC_SETTING = /_(?:URL|ORIGIN|HOST|DOMAIN|ID|SLUG|NAME|BUCKET|ENDPOINT)$/u;

export function isPublicSettingName(name) {
  return PUBLIC_SETTING.test(String(name));
}

// Words that make a variable's name a credential's: its value is registered.
const CREDENTIAL_WORDS = new Set([
  ...["token", "tokens", "secret", "secrets", "password", "passwords", "passwd"],
  ...["key", "keys", "private", "auth", "salt", "salts", "credential", "credentials"],
]);

// Registers the values of `env` (a run's environment) whose names are a
// credential's (PLOI_API_TOKEN, GETQUICK_STOREFRONT_PROXY_SECRET,
// COMPOSER_AUTH), but configuration named as such and file paths. Everything
// else in it (HOME, PATH) is left alone, so ordinary output isn't masked.
export function registerEnvironmentSecrets(env) {
  for (const [name, value] of Object.entries(env ?? {})) {
    const words = name.toLowerCase().split(/[^a-z0-9]+/u);
    // A path (SSH_AUTH_SOCK, *_CREDENTIALS files) names where a credential
    // is, and is printed in ordinary output; it is never one itself.
    const path = typeof value === "string" && /^[/~]/u.test(value.trim());
    if (!path && !isPublicSettingName(name) && words.some((word) => CREDENTIAL_WORDS.has(word))) {
      registerSecret(value);
    }
  }
}

// Runs `body` with a registry of its own.
export function withSecretScope(body) {
  return scope.run(new Set(), body);
}

// Registers `value` as a secret of the current run. Outside a run, or for a
// short or non-string value, does nothing.
export function registerSecret(value) {
  const secrets = scope.getStore();
  if (!secrets || typeof value !== "string") return;
  const trimmed = value.trim();
  if (trimmed.length < MINIMUM_SECRET_LENGTH) return;
  secrets.add(trimmed);
  const escaped = JSON.stringify(trimmed).slice(1, -1);
  if (escaped !== trimmed) secrets.add(escaped);
}

// `text` with every registered secret of the current run replaced.
export function redactKnownSecrets(text) {
  const secrets = scope.getStore();
  if (!secrets || secrets.size === 0 || typeof text !== "string") return text;
  let output = text;
  // Longest first, so a secret containing another is replaced whole.
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    output = output.replaceAll(secret, REDACTED);
  }
  return output;
}

// `stream` with every write passed through redactKnownSecrets; everything
// else (isTTY, columns, on, …), as Clack's prompts read it, is the stream's.
export function redactingStream(stream) {
  return new Proxy(stream, {
    get(target, property) {
      if (property === "write") {
        return (chunk, ...rest) =>
          target.write(
            typeof chunk === "string"
              ? redactKnownSecrets(chunk)
              : chunk instanceof Uint8Array
                ? redactKnownSecrets(Buffer.from(chunk).toString("utf8"))
                : chunk,
            ...rest,
          );
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
