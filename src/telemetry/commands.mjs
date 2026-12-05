// `gq telemetry`: a Site's Plugin telemetry credential (gq-platform ADR 0016),
// one per stage, staging or production. Local and dev never get one.
//
// - provision, rotate: a new key pair; the private key goes to the Site's
//   Sigillo environment for the stage (over stdin, never argv, disk or
//   output), then the public key to gq-telemetry's Site registry.
// - revoke, off, on: the stage's key or status in the registry.
// - status: the registry's record against the key ID derived from the
//   private key Sigillo keeps.
// - ploi: the stage's credential and collector settings into the Ploi site's
//   .env, for the stage gq.ops.json `ploi.stage` names (production when left
//   out).
//
// The Site ID is gq.ops.json `project`.
//
//   gq telemetry provision | rotate | revoke <staging|production>
//   gq telemetry off | on <staging|production>
//   gq telemetry status <staging|production> [--json]
//   gq telemetry ploi <staging|production> [--dry-run]

import { printValue } from "../cli/output.mjs";
import { registerSecret } from "../cli/secret-output.mjs";
import { createReporter } from "../cli/reporter.mjs";
import { applyEnv, hasAssignment, isParseableDotenv, parseDotenv } from "../dotenv-text.mjs";
import { createPloiServerClient, ploiEnvText, UNREADABLE_ENV } from "../ploi/server-client.mjs";
import { sigilloSecrets } from "../sigillo/client.mjs";
import {
  generateCredential,
  keyIdOfPrivateKey,
  telemetrySiteId,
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
  const checkedStage = telemetryStage(stage, usage);
  return runner({
    ...dependencies,
    stage: checkedStage,
    siteId: telemetrySiteId(dependencies.context.config.project),
  });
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
// key the registry accepts always has its private half in Sigillo. The
// registry replaces the old key only once the new one is stored; if
// registering fails, the old key and the CMS that has it keep working, status
// reports the seed Sigillo keeps as unregistered, and rotating again recovers.
function runIssue(action) {
  return async ({ context, env, exec, fetch, io, interactive, stage, siteId }) => {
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
    registerSecret(credential.privateKey);
    // Sigillo's stderr may repeat the value it was given, so only its exit code
    // leaves the catch: the error itself is dropped, never kept as a cause.
    let failedExit;
    try {
      await secrets.set(TELEMETRY_PRIVATE_KEY, credential.privateKey);
    } catch (error) {
      failedExit = error.exitCode ?? "unknown";
    }
    if (failedExit !== undefined) {
      throw new Error(
        `Sigillo ${secrets.name} didn't store ${TELEMETRY_PRIVATE_KEY} (exit ${failedExit}); nothing was registered, and ${siteId} ${stage}'s registered key is unchanged.`,
      );
    }
    ui.step(`Stored ${TELEMETRY_PRIVATE_KEY} in Sigillo ${secrets.name}.`);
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
async function runRevoke({ context, env, exec, fetch, io, interactive, stage, siteId }) {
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
  return async ({ context, env, exec, fetch, io, interactive, stage, siteId }) => {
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
      }${stage === ploiStage(context.config) ? ` To switch the CMS itself, run gq sigillo run staging -- gq telemetry ploi ${stage}, then a CMS release.` : ""}`,
    );
    return 0;
  };
}

// Read-only. Passes when the stage's registered key is the one whose private
// key its Sigillo environment keeps (by the key ID derived from it), so the CMS that gets that Sigillo key can send. A Site
// switched off still passes, and says so.
async function runStatus({ context, parsed, env, exec, fetch, io, stage, siteId }) {
  const registry = await connectRegistry({ context, env, exec, fetch, io }, siteId);
  const secrets = await sigilloSecrets({ context, env, exec }, stage);
  const record = await registry.read(stage);
  const sigilloKeyId = keyIdOfPrivateKey(await readPrivateKey(secrets));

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

// The stage's stored private key, or "" when Sigillo has none. Never repeats
// Sigillo's stderr (untrusted output).
async function readPrivateKey(secrets) {
  try {
    return await secrets.get(TELEMETRY_PRIVATE_KEY);
  } catch {
    return "";
  }
}

// Gives the Ploi site's CMS what gq-config's collector needs, as lines of its
// .env, leaving every other line as it is:
//
// - the credential, while the registry holds a key for the stage: the private
//   key from the stage's Sigillo environment, and the key ID derived from it,
//   which must be the registered one. Without a registered key (revoked), the
//   two lines are emptied, so the collector has no credential.
// - the Site ID and the receiver's origin (GQ Platform `ops`).
// - the Site's own off switch, mirroring the stage's registry status: set while
//   it is off, emptied once it is on again.
//
// gq.ops.json names one Ploi site, whose CMS is one stage, `ploi.stage`
// (production when left out); only that stage is delivered. A credential goes
// only to a CMS whose own WordPress stage is that stage too, since gq-config
// signs snapshots with it: gq never sets it, that's the Site's decision.
// Never takes the credential from the command's environment: under `gq sigillo
// run staging` that is staging's, whatever the stage. The next CMS release
// copies the .env into the CMS. Idempotent.
async function runPloi({ context, parsed, env, exec, fetch, io, interactive, stage, siteId }) {
  const ops = context.config;
  const cmsStage = ploiStage(ops);
  if (stage !== cmsStage) {
    throw new Error(
      `gq.ops.json's Ploi site is ${siteId}'s ${cmsStage} CMS (ploi.stage), so gq telemetry ploi delivers ${cmsStage} only, not ${stage}.`,
    );
  }
  if (!ops.ploi?.siteId) throw new Error("gq.ops.json ploi.siteId is required.");
  const client = createPloiServerClient({
    token: context.env.PLOI_API_TOKEN,
    serverId: ops.ploi.serverId,
    fetch,
  });
  const registry = await connectRegistry({ context, env, exec, fetch, io }, siteId);
  const record = await existingRecord(registry, siteId, stage);
  const switchedOff = record.status === "off";
  // An offboarded Site's CMS may only be cleared. It never gets a key again
  // (ADR 0011).
  const offboarded = Boolean(ops.offboarded);
  if (offboarded && record.key_id && !switchedOff) {
    throw new Error(
      `${siteId} is offboarded (gq.ops.json offboarded): gq telemetry ploi would give its CMS a working key. Run gq telemetry off ${stage} or revoke ${stage} first; ploi then only clears the CMS.`,
    );
  }
  // The CMS mustn't send while the stage is off, has no registered key, or the
  // Site is offboarded. Clearing it (the off switch set, the credential
  // emptied) depends on the registry's record alone: it reads neither a seed
  // nor the receiver, so nothing missing there can stop it.
  const clearing = switchedOff || !record.key_id || offboarded;
  const delivery = clearing
    ? null
    : await deliverySettings({ context, env, exec, io, stage, record });

  const ui = createReporter(io, interactive);
  ui.intro(`Ploi .env · Plugin telemetry ${siteId} ${stage}`);
  const envPath = `/sites/${ops.ploi.siteId}/env`;
  const current = ploiEnvText(await client.request("GET", envPath));
  if (typeof current !== "string" || !current.trim()) {
    throw new Error("The Ploi site has no .env yet; run gq ploi provision first.");
  }
  // Never written over: text that isn't a .env (an error, "Permission denied").
  if (!isParseableDotenv(current)) throw new Error(UNREADABLE_ENV);
  // A key the CMS would sign with another stage is one the receiver rejects.
  // Clearing sends nothing, so it goes ahead whatever the CMS's stage.
  const wordpressStage = wordpressStageOf(current);
  if (!clearing && wordpressStage !== stage) {
    // Only a known stage's name is repeated: the .env's other text isn't shown.
    const named = /^(local|development|staging|production)$/u.test(wordpressStage)
      ? wordpressStage
      : "something else";
    throw new Error(
      `The Ploi .env's WordPress stage is ${named} (WP_ENVIRONMENT_TYPE, or WP_ENV), not ${stage}: its CMS would sign ${stage}'s snapshots as another stage, so nothing was changed. Setting the CMS's stage is the Site's decision; once its .env says ${stage}, re-run.`,
    );
  }
  const lines = clearing
    ? {
        ...emptied(current, [TELEMETRY_PRIVATE_KEY, TELEMETRY_KEY_ID]),
        [TELEMETRY_DISABLED]: "1",
      }
    : {
        [TELEMETRY_PRIVATE_KEY]: delivery.privateKey,
        [TELEMETRY_KEY_ID]: delivery.keyId,
        [TELEMETRY_SITE_ID]: siteId,
        [TELEMETRY_URL]: delivery.receiverOrigin,
        ...emptied(current, [TELEMETRY_DISABLED]),
      };
  const state = clearing ? "switched off, no key" : `key ${delivery.keyId}, switched on`;
  // Every telemetry line as the exact literal gq intends (never one that
  // resolves through another variable).
  const { output, changed } = applyEnv(current, lines, { literal: true });
  if (changed.length === 0) {
    ui.outro(`The Ploi .env already has ${siteId} ${stage}'s telemetry settings: ${state}.`);
    return 0;
  }
  ui.note(changed.map((name) => `~ ${name}`).join("\n"), "Plan (values not shown)");
  if (parsed.dryRun) {
    ui.outro("Dry run: nothing changed.");
    return 0;
  }
  // Ploi's answer may repeat the .env it was sent, so only its status leaves
  // the catch: the error itself is dropped, never kept as a cause.
  let failedStatus;
  try {
    await client.request("PATCH", envPath, { content: output });
  } catch (error) {
    failedStatus = error.status ?? "unknown";
  }
  if (failedStatus !== undefined) {
    throw new Error(
      `Ploi didn't update the .env (HTTP ${failedStatus}); its answer isn't shown, since it may repeat the .env.`,
    );
  }
  ui.outro(`Updated: ${state}. The next CMS release copies the .env into the CMS.`);
  return 0;
}

// The stage of the CMS on gq.ops.json's Ploi site.
function ploiStage(ops) {
  return ops.ploi?.stage ?? "production";
}

// The WordPress stage the CMS's .env gives it, as Bedrock's
// config/application.php reads it: WP_ENVIRONMENT_TYPE when set, else WP_ENV,
// else production. gq-config signs with wp_get_environment_type().
function wordpressStageOf(source) {
  const values = parseDotenv(source);
  return values.WP_ENVIRONMENT_TYPE || values.WP_ENV || "production";
}

// What a CMS that may send gets: the stage's private key from Sigillo, its
// derived key ID, which must be the registered one, and the receiver's origin.
async function deliverySettings({ context, env, exec, io, stage, record }) {
  const secrets = await sigilloSecrets({ context, env, exec }, stage);
  const privateKey = await readPrivateKey(secrets);
  if (!privateKey) {
    throw new Error(
      `Sigillo ${secrets.name} has no ${TELEMETRY_PRIVATE_KEY} for the registered key ${record.key_id}: run gq telemetry rotate ${stage}.`,
    );
  }
  const keyId = keyIdOfPrivateKey(privateKey);
  if (keyId !== record.key_id) {
    throw new Error(
      `Sigillo ${secrets.name} keeps key ${keyId ?? "that isn't a 32-byte seed"}, not the registered ${record.key_id}: run gq telemetry rotate ${stage}.`,
    );
  }
  const receiver = await readFleetSettings({ context, env, exec, io }, [RECEIVER_URL]);
  return { privateKey, keyId, receiverOrigin: httpsOrigin(RECEIVER_URL, receiver[RECEIVER_URL]) };
}

// Empty values for those of `names` the .env assigns anywhere (exported,
// spaced or repeated), so every such line is cleared and none is added.
function emptied(source, names) {
  return Object.fromEntries(
    names.filter((name) => hasAssignment(source, name)).map((name) => [name, ""]),
  );
}
