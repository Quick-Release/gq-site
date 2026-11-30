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

// The configuration gq reads from Sigillo and prints by design, by name: the
// CI broker's URL, the GETQUICK CI App's ID, slug and installation, and Plugin
// telemetry's two addresses. Every other value read is a secret
// (default-deny), the telemetry registry's client ID included.
const PUBLIC_SETTINGS = new Set([
  "GQ_CI_BROKER_URL",
  "GQ_CI_GITHUB_APP_ID",
  "GQ_CI_GITHUB_APP_SLUG",
  "GQ_CI_GITHUB_APP_INSTALLATION_ID",
  "GQ_TELEMETRY_REGISTRY_URL",
  "GQ_TELEMETRY_RECEIVER_URL",
]);

export function isPublicSettingName(name) {
  return PUBLIC_SETTINGS.has(String(name));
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
  // Every match of every secret, merged where they overlap or nest, each
  // merged range replaced once: no part of any secret is left beside a mask.
  const ranges = mergedRanges(matchRanges(text, secrets));
  let output = "";
  let cursor = 0;
  for (const [start, end] of ranges) {
    output += `${text.slice(cursor, start)}${REDACTED}`;
    cursor = end;
  }
  return output + text.slice(cursor);
}

// [start, end) of each occurrence of each secret in `text`.
function matchRanges(text, secrets) {
  const ranges = [];
  for (const secret of secrets) {
    for (let index = text.indexOf(secret); index !== -1; index = text.indexOf(secret, index + 1)) {
      ranges.push([index, index + secret.length]);
    }
  }
  return ranges;
}

function mergedRanges(ranges) {
  const merged = [];
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

// Where a write may cut `text`: before the longest end that could start a
// secret, and never inside a match (moved back to its start), so nothing of
// a secret goes out ahead of the rest of it.
function safeCut(text) {
  const secrets = scope.getStore();
  if (!secrets || secrets.size === 0) return text.length;
  let cut = text.length - pendingPrefixLength(text);
  const ranges = mergedRanges(matchRanges(text, secrets));
  for (const [start, end] of ranges) {
    if (start < cut && end > cut) cut = start;
  }
  return cut;
}

// The longest end of `text` that is the start of a registered secret (but not
// a whole one): what a write must hold back, so a secret split across two
// writes is still seen whole.
function pendingPrefixLength(text) {
  const secrets = scope.getStore();
  if (!secrets || secrets.size === 0) return 0;
  let longest = 0;
  for (const secret of secrets) {
    const limit = Math.min(secret.length - 1, text.length);
    for (let length = limit; length > longest; length -= 1) {
      if (secret.startsWith(text.slice(text.length - length))) {
        longest = length;
        break;
      }
    }
  }
  return longest;
}

// `stream` with every write passed through redactKnownSecrets; everything
// else (isTTY, columns, on, …), as Clack's prompts read it, is the stream's.
// A write that ends with the start of a registered secret holds that end back
// until the next write (or flushRedacted(), which run() calls when it ends), so
// two writes can't carry one secret past it. Without one, a write goes out at
// once.
export function redactingStream(stream) {
  let pending = "";
  const emit = (text, rest) => {
    if (text) return stream.write(redactKnownSecrets(text), ...rest);
    // All of it held back: the write still completes, as far as its caller
    // can tell.
    const callback = rest.findLast((argument) => typeof argument === "function");
    if (callback) queueMicrotask(() => callback());
    return true;
  };
  return new Proxy(stream, {
    get(target, property) {
      if (property === "flushRedacted") {
        return () => {
          const text = pending;
          pending = "";
          emit(text, []);
        };
      }
      if (property === "write") {
        return (chunk, ...rest) => {
          if (typeof chunk !== "string" && !(chunk instanceof Uint8Array)) {
            return target.write(chunk, ...rest);
          }
          // Held text stays raw, so a secret (nested, overlapping or ending
          // with its own beginning) is always matched whole; what goes out is
          // cut where no secret is split, then masked.
          const text =
            pending + (typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
          const cut = safeCut(text);
          pending = text.slice(cut);
          return emit(text.slice(0, cut), rest);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
