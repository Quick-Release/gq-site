// The fleet's Plugin telemetry settings, one set per stage, since gq-telemetry
// runs each stage as its own deployment: its own host, which serves both the
// receiver (/v1/snapshots) and the Site registry (/v1/registry/…), and its
// own operator Access service token, which that stage's registry alone
// admits (gq-telemetry docs/deploying-staging.md, docs/deploying-production.md).
//
// The hosts aren't secret, so they're fixed here, by stage. The tokens are
// kept once in GQ Platform `ops`, and gq reads them per command, into memory,
// through the Site's Sigillo CLI and the operator's own login (gq-platform
// ADR 0013). A stage's token is only ever read by its own name and sent to its
// own host, so a staging command can never use production's token or host,
// nor the reverse. They're read from `ops` only, never from a Site's copy or
// the shell, so a read-only agent token (GQ Platform `agent`) never reaches a
// registry write through gq.

import { PLATFORM_LOCATION } from "../sigillo/platform.mjs";
import { readPlatformValues } from "../sigillo/registry-credentials.mjs";

// Each stage's gq-telemetry host: its registry and its receiver, which the CMS
// sends snapshots to (the collector adds /v1/snapshots).
export const TELEMETRY_ORIGINS = Object.freeze({
  staging: "https://telemetry-staging.bnq.pt",
  production: "https://telemetry.bnq.pt",
});

// The stage's gq-telemetry origin. Throws for any other stage.
export function telemetryOrigin(stage) {
  if (!Object.hasOwn(TELEMETRY_ORIGINS, stage)) {
    throw new Error(`Plugin telemetry has no ${stage} stage. Use staging or production.`);
  }
  return TELEMETRY_ORIGINS[stage];
}

// The names in GQ Platform `ops` of the stage's operator service token (the
// gq-telemetry-<stage>-registry token's Client ID and Secret).
export function registryTokenNames(stage) {
  telemetryOrigin(stage);
  const prefix = `GQ_TELEMETRY_${stage.toUpperCase()}_REGISTRY_CLIENT`;
  return Object.freeze({ id: `${prefix}_ID`, secret: `${prefix}_SECRET` });
}

// The stage's operator service token, { id, secret }, from GQ Platform `ops`.
// Throws naming the two (never their values) and why `ops` didn't give them.
export async function readRegistryToken({ context, env, exec }, stage) {
  const names = registryTokenNames(stage);
  const { values, problem } = await readPlatformValues({ context, env, exec }, [
    names.id,
    names.secret,
  ]);
  if (!values[names.id] || !values[names.secret]) {
    throw new Error(
      `${names.id} and ${names.secret} are missing: gq reads ${stage}'s registry token only from ` +
        `${PLATFORM_LOCATION}, and ${problem}.`,
    );
  }
  return { id: values[names.id], secret: values[names.secret] };
}
