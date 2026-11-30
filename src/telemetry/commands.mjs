// `gq telemetry`: a Site's Plugin telemetry credential (gq-platform ADR 0016),
// one per stage, staging or production. Local and dev never get one.
//
// - provision, rotate: a new key pair; the private key goes to the Site's
//   Sigillo environment for the stage (over stdin, never argv, disk or
//   output), then the public key to gq-telemetry's Site registry.
// - revoke, off, on: the stage's key or status in the registry.
// - status: the registry's record against the key ID Sigillo keeps.
// - ploi: the stage's credential from Sigillo into the Ploi site's .env.
//
// The Site ID is gq.ops.json `project`.
//
//   gq telemetry provision | rotate | revoke <staging|production>
//   gq telemetry off | on <staging|production>
//   gq telemetry status <staging|production> [--json]
//   gq telemetry ploi <staging|production> [--dry-run]

import { printValue } from "../cli/output.mjs";
import { createReporter } from "../cli/reporter.mjs";
import { applyEnv, parseDotenv } from "../dotenv-text.mjs";
import { createPloiServerClient } from "../ploi/server-client.mjs";
import { sigilloSecrets } from "../sigillo/client.mjs";
import {
  generateCredential,
  TELEMETRY_DISABLED,
  TELEMETRY_KEY_ID,
  TELEMETRY_PRIVATE_KEY,
  TELEMETRY_SITE_ID,
  TELEMETRY_URL,
  TELEMETRY_STAGES,
} from "./credential.mjs";
import { httpsOrigin, readFleetSettings, RECEIVER_URL } from "./fleet.mjs";
import { connectRegistry } from "./registry.mjs";

// The Site's local and development environments, refused by name.
const LOCAL_STAGES = new Set(["local", "dev", "development"]);

// Action → [usage, the options it accepts, runner].
const TELEMETRY_COMMANDS = new Map([
  ["provision", ["gq telemetry provision <staging|production>", [], runIssue("provision")]],
  ["rotate", ["gq telemetry rotate <staging|production>", [], runIssue("rotate")]],
  ["revoke", ["gq telemetry revoke <staging|production>", [], runRevoke]],
  ["off", ["gq telemetry off <staging|production>", [], runSwitch("off")]],
  ["on", ["gq telemetry on <staging|production>", [], runSwitch("active")]],
  ["status", ["gq telemetry status <staging|production>", [], runStatus]],
  ["ploi", ["gq telemetry ploi <staging|production> [--dry-run]", ["dryRun"], runPloi]],
]);

export const TELEMETRY_USAGE = [...TELEMETRY_COMMANDS.values()].map(([usage]) => usage);

export function isTelemetryCommand(command) {
  return command[0] === "telemetry" && TELEMETRY_COMMANDS.has(command[1]);
}

export function telemetryCommandOptions(command) {
  return isTelemetryCommand(command) ? TELEMETRY_COMMANDS.get(command[1])[1] : undefined;
}

// Resolves to an exit code.
export function runTelemetryCommand(command, dependencies) {
  const [, action, stage, ...extra] = command;
  const [usage, , runner] = TELEMETRY_COMMANDS.get(action);
  if (extra.length > 0) throw new Error(`Usage: ${usage}`);
  return runner({ ...dependencies, stage: telemetryStage(stage, usage) });
}

function telemetryStage(stage, usage) {
  if (TELEMETRY_STAGES.includes(stage)) return stage;
  if (stage === undefined) throw new Error(`Usage: ${usage}`);
  if (LOCAL_STAGES.has(stage)) {
    throw new Error(
      `${stage} never gets a telemetry credential, so it can never send Plugin telemetry (gq-platform ADR 0016). Use staging or production.`,
    );
  }
  throw new Error(`Unknown telemetry stage: ${stage}. Use staging or production.`);
}

// Provision and rotate: a fresh key pair, stored before it is registered, so a
// key the registry accepts always has its private half in Sigillo.
function runIssue(action) {
  return async ({ context, env, exec, fetch, io, interactive, stage }) => {
    const siteId = context.config.project;
    const ui = createReporter(io, interactive);
    ui.intro(`Plugin telemetry · ${action} ${siteId} ${stage}`);
    const registry = await connectRegistry({ context, env, exec, fetch, io }, siteId);
    const secrets = await sigilloSecrets({ context, env, exec }, stage);

    const current = (await registry.read(stage))?.key_id ?? null;
    if (action === "provision" && current) {
      throw new Error(
        `${siteId} ${stage} already has telemetry key ${current}; rotate it with gq telemetry rotate ${stage}.`,
      );
    }
    if (action === "rotate" && !current) {
      throw new Error(
        `${siteId} ${stage} has no telemetry key to rotate; run gq telemetry provision ${stage}.`,
      );
    }

    const credential = generateCredential();
    await secrets.set(TELEMETRY_PRIVATE_KEY, credential.privateKey);
    await secrets.set(TELEMETRY_KEY_ID, credential.keyId);
    ui.step(`Stored ${TELEMETRY_PRIVATE_KEY} and ${TELEMETRY_KEY_ID} in Sigillo ${secrets.name}.`);
    const record = await registry.registerKey(stage, credential.publicKey);
    if (record.key_id !== credential.keyId) {
      throw new Error(
        `The telemetry registry answered with key ${record.key_id ?? "none"}, not ${credential.keyId}.`,
      );
    }
    ui.outro(
      `${action === "rotate" ? `Replaced key ${current} with` : "Registered key"} ${credential.keyId} for ${siteId} ${stage}.`,
    );
    return 0;
  };
}

// The registry's record for a stage, or a message naming what to do first.
async function existingRecord(registry, siteId, stage) {
  const record = await registry.read(stage);
  if (!record) {
    throw new Error(
      `${siteId} ${stage} isn't in the telemetry registry; run gq telemetry provision ${stage} first.`,
    );
  }
  return record;
}

// The receiver rejects the stage's snapshots until a new key is provisioned.
async function runRevoke({ context, env, exec, fetch, io, interactive, stage }) {
  const siteId = context.config.project;
  const ui = createReporter(io, interactive);
  ui.intro(`Plugin telemetry · revoke ${siteId} ${stage}`);
  const registry = await connectRegistry({ context, env, exec, fetch, io }, siteId);
  const { key_id: revoked } = await existingRecord(registry, siteId, stage);
  await registry.revokeKey(stage);
  ui.outro(
    `Revoked ${siteId} ${stage}'s telemetry key${revoked ? ` ${revoked}` : ""}: the receiver rejects its snapshots until gq telemetry provision ${stage} issues a new one.`,
  );
  return 0;
}

// The receiver's side of the per-Site off switch (ADR 0016, decision 9), for
// one stage; the key is kept, so switching on needs no new credential.
function runSwitch(status) {
  return async ({ context, env, exec, fetch, io, interactive, stage }) => {
    const siteId = context.config.project;
    const ui = createReporter(io, interactive);
    ui.intro(`Plugin telemetry · ${status === "off" ? "off" : "on"} ${siteId} ${stage}`);
    const registry = await connectRegistry({ context, env, exec, fetch, io }, siteId);
    await existingRecord(registry, siteId, stage);
    await registry.setStatus(stage, status);
    ui.outro(
      `${
        status === "off"
          ? `${siteId} ${stage} is switched off: the receiver rejects its snapshots. Its key is kept.`
          : `${siteId} ${stage} is switched on.`
      } To switch the CMS itself, run gq sigillo run staging -- gq telemetry ploi ${stage}, then a CMS release.`,
    );
    return 0;
  };
}

// Read-only. Passes when the stage's registered key is the one its Sigillo
// environment keeps, so the CMS that gets that Sigillo key can send. A Site
// switched off still passes, and says so.
async function runStatus({ context, parsed, env, exec, fetch, io, stage }) {
  const siteId = context.config.project;
  const registry = await connectRegistry({ context, env, exec, fetch, io }, siteId);
  const secrets = await sigilloSecrets({ context, env, exec }, stage);
  const record = await registry.read(stage);
  let sigilloKeyId;
  try {
    sigilloKeyId = (await secrets.get(TELEMETRY_KEY_ID)) || null;
  } catch {
    sigilloKeyId = null;
  }

  const keyId = record?.key_id ?? null;
  let problem;
  if (!record)
    problem = `${siteId} ${stage} isn't registered: run gq telemetry provision ${stage}.`;
  else if (!keyId) problem = `${siteId} ${stage} has no key: run gq telemetry provision ${stage}.`;
  else if (sigilloKeyId !== keyId) {
    problem = `Sigillo ${secrets.name} keeps key ${sigilloKeyId ?? "none"}, not the registered ${keyId}: run gq telemetry rotate ${stage}.`;
  }
  const result = {
    siteId,
    stage,
    registered: Boolean(record),
    status: record?.status ?? null,
    keyId,
    sigilloKeyId,
    ok: !problem,
  };
  if (parsed.json) {
    printValue(io, result, parsed);
  } else {
    printValue(io, result);
    if (problem) io.out(problem);
    else if (record.status === "off")
      io.out(`${siteId} ${stage} is switched off: the receiver rejects its snapshots.`);
    else io.out(`${siteId} ${stage} is registered with the key Sigillo ${secrets.name} keeps.`);
  }
  return problem ? 1 : 0;
}

// Gives the Ploi site's CMS what gq-config's collector needs for the stage,
// as lines of its .env, leaving every other line as it is: the credential,
// read from the stage's Sigillo environment once the registry holds its key
// for the stage, the Site ID, the receiver's
// origin from GQ Platform `ops`, and the Site's own off switch, mirroring the
// stage's status in the registry (set while it is off, cleared once it is on
// again). The next CMS release copies the .env into the CMS. Never takes the
// credential from the command's environment: under `gq sigillo run staging`
// that is staging's, whatever stage was asked for. Idempotent.
async function runPloi({ context, parsed, env, exec, fetch, io, interactive, stage }) {
  const ops = context.config;
  const siteId = ops.project;
  if (!ops.ploi?.siteId) throw new Error("gq.ops.json ploi.siteId is required.");
  const client = createPloiServerClient({
    token: context.env.PLOI_API_TOKEN,
    serverId: ops.ploi.serverId,
    fetch,
  });
  const secrets = await sigilloSecrets({ context, env, exec }, stage);
  const credential = {};
  for (const name of [TELEMETRY_PRIVATE_KEY, TELEMETRY_KEY_ID]) {
    try {
      credential[name] = await secrets.get(name);
    } catch {
      // Never repeats Sigillo's stderr (untrusted output).
      credential[name] = "";
    }
  }
  if (!credential[TELEMETRY_PRIVATE_KEY] || !credential[TELEMETRY_KEY_ID]) {
    throw new Error(
      `Sigillo ${secrets.name} has no ${TELEMETRY_PRIVATE_KEY} and ${TELEMETRY_KEY_ID}: run gq telemetry provision ${stage} first.`,
    );
  }
  const receiver = await readFleetSettings({ context, env, exec, io }, [RECEIVER_URL]);
  const registry = await connectRegistry({ context, env, exec, fetch, io }, siteId);
  const record = await existingRecord(registry, siteId, stage);
  const kept = credential[TELEMETRY_KEY_ID];
  if (!record.key_id) {
    throw new Error(
      `Sigillo ${secrets.name} keeps key ${kept}, but ${siteId} ${stage} has none registered: run gq telemetry provision ${stage}.`,
    );
  }
  if (record.key_id !== kept) {
    throw new Error(
      `Sigillo ${secrets.name} keeps key ${kept}, not the registered ${record.key_id}: run gq telemetry rotate ${stage}.`,
    );
  }
  const switchedOff = record.status === "off";

  const ui = createReporter(io, interactive);
  ui.intro(`Ploi .env · Plugin telemetry ${siteId} ${stage}`);
  const envPath = `/sites/${ops.ploi.siteId}/env`;
  const response = await client.request("GET", envPath);
  const current = response?.data ?? response?.env;
  if (typeof current !== "string" || !current.trim()) {
    throw new Error("The Ploi site has no .env yet; run gq ploi provision first.");
  }
  // Set while off; emptied once on again; never added to a stage that's on.
  let offSwitch = {};
  if (switchedOff) offSwitch = { [TELEMETRY_DISABLED]: "1" };
  else if (parseDotenv(current)[TELEMETRY_DISABLED]) offSwitch = { [TELEMETRY_DISABLED]: "" };
  const { output, changed } = applyEnv(current, {
    ...credential,
    [TELEMETRY_SITE_ID]: siteId,
    [TELEMETRY_URL]: httpsOrigin(RECEIVER_URL, receiver[RECEIVER_URL]),
    ...offSwitch,
  });
  const state = switchedOff ? "switched off" : "switched on";
  if (changed.length === 0) {
    ui.outro(`The Ploi .env already has ${siteId} ${stage}'s telemetry settings, ${state}.`);
    return 0;
  }
  ui.note(changed.map((name) => `~ ${name}`).join("\n"), "Plan (values not shown)");
  if (parsed.dryRun) {
    ui.outro("Dry run: nothing changed.");
    return 0;
  }
  await client.request("PATCH", envPath, { content: output });
  ui.outro(
    `Updated with key ${credential[TELEMETRY_KEY_ID]}, ${state}. The next CMS release copies the .env into the CMS.`,
  );
  return 0;
}
