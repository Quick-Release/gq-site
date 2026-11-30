import { setTimeout } from "node:timers/promises";

import { log } from "@clack/prompts";
import { runCli } from "./cli/dispatch.mjs";
import { redactingStream, redactKnownSecrets, withSecretScope } from "./cli/secret-output.mjs";

// The whole CLI behind one in-process call: every provider request goes
// through `fetch`, every child process through `exec`, every DNS lookup
// through `lookup` (node:dns/promises' signature), every wait through
// `clock` ({ now(), sleep(ms) }), the input a command reads
// (git's credential request) from `stdin`, and every value a
// command needs from its surroundings comes from `cwd` and `env`; no command
// reads the process's own environment or directory. bin/gq.mjs is the only
// caller that wires in the real ones. Resolves to the process exit code.
export async function run(
  argv,
  {
    cwd,
    env = {},
    fetch = unavailable("fetch"),
    exec = unavailable("exec"),
    lookup = unavailable("lookup"),
    clock = SYSTEM_CLOCK,
    stdin,
    stdout,
    stderr,
    interactive = false,
  } = {},
) {
  if (typeof cwd !== "string" || cwd === "") throw new TypeError("run() requires a cwd.");
  if (typeof stdout?.write !== "function" || typeof stderr?.write !== "function") {
    throw new TypeError("run() requires stdout and stderr streams.");
  }
  // Every write, Clack's included, goes through the run's secret backstop.
  const out = redactingStream(stdout);
  const err = redactingStream(stderr);
  const io = {
    stdout: out,
    stderr: err,
    out: (line) => out.write(`${line}\n`),
    err: (line) => err.write(`${line}\n`),
  };
  return withSecretScope(async () => {
    try {
      return await runInScope(argv, {
        cwd,
        env,
        fetch,
        exec,
        lookup,
        clock,
        stdin,
        io,
        interactive,
      });
    } finally {
      // Whatever a write held back (the start of a secret) goes out, masked.
      out.flushRedacted();
      err.flushRedacted();
    }
  });
}

async function runInScope(argv, { cwd, env, fetch, exec, lookup, clock, stdin, io, interactive }) {
  try {
    return (
      (await runCli(argv, {
        cwd,
        env,
        fetch,
        exec,
        lookup,
        clock,
        stdin,
        io,
        interactive,
      })) ?? 0
    );
  } catch (error) {
    const message = redactKnownSecrets(error instanceof Error ? error.message : String(error));
    if (interactive) log.error(message);
    else io.err(`gq: ${message}`);
    return 1;
  }
}

const SYSTEM_CLOCK = { now: () => Date.now(), sleep: (ms) => setTimeout(ms) };

function unavailable(name) {
  return () => {
    throw new Error(`run() was called without ${name}, and this command needs it.`);
  };
}
