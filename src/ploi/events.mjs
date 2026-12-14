// Gives the Ploi site's CMS what its publication events need:
//
// - the key it signs them with (PUBLICATION_EVENT_SECRET, from the secret
//   store): the same per-Site secret `pnpm deploy:frontend` and CI releases
//   bind to the Frontend, so the Frontend accepts this CMS's events and no
//   other's. Sets that one .env line and leaves every other as it is; never
//   shows the value.
// - the crontab that retries the events the Frontend didn't confirm
//   (`wp gq-events retry-due`, every minute, as the site's system user;
//   ADR 0008), then asks the Frontend to reconcile with WordPress (ADR 0009).
//   WordPress's own scheduled events run on another crontab, which
//   `gq ploi provision` adds (ADR 0022).
// - when Sigillo has one, the bearer GQ Config's Consent tab reads the
//   Frontend's consent records with (CONSENT_READ_TOKEN, written as
//   GETQUICK_CONSENT_READ_TOKEN; ADR 0019), with the GETQUICK_FRONTEND_URL
//   it is the only origin GQ Config sends it to.
//
// Idempotent.
//
//   gq ploi events [--dry-run]

import { applyEnv, isParseableDotenv } from "../dotenv-text.mjs";
import { createReporter } from "../cli/reporter.mjs";
import { MINIMUM_SECRET_LENGTH } from "../frontend/commands.mjs";
import { CMS_CONSENT_READ_TOKEN, CONSENT_READ_TOKEN } from "../frontend/consent.mjs";
import { refuseOnCommerce } from "../manifest/variant.mjs";
import { findCrontab, retryCrontab } from "./crontabs.mjs";
import { createPloiServerClient, ploiEnvText, UNREADABLE_ENV } from "./server-client.mjs";

export { RETRY_COMMAND, retryCrontab } from "./crontabs.mjs";

export const EVENT_SECRET = "PUBLICATION_EVENT_SECRET";

/**
 * What the Ploi site's CMS has for its events: its .env with `secret` (and,
 * when given, `consentToken` with the Frontend URL) applied (`changed` names
 * the lines that are missing or differ; values are never returned), the retry
 * crontab it needs, and the one it has, if any. Read-only. `gq ploi events`
 * applies it; `gq site check` reports it.
 */
export async function inspectCmsEvents({ ops, token, secret, consentToken, fetch }) {
  const client = createPloiServerClient({ token, serverId: ops.ploi.serverId, fetch });
  const sitePath = `/sites/${ops.ploi.siteId}`;
  const response = await client.request("GET", `${sitePath}/env`);
  const current = ploiEnvText(response);
  if (typeof current !== "string" || !current.trim()) {
    throw new Error("The Ploi site has no .env yet; run gq ploi provision first.");
  }
  // Never written over: text that isn't a .env (an error, "Permission denied").
  if (!isParseableDotenv(current)) throw new Error(UNREADABLE_ENV);
  const { output, changed } = applyEnv(current, {
    [EVENT_SECRET]: secret,
    ...(consentToken
      ? {
          [CMS_CONSENT_READ_TOKEN]: consentToken,
          GETQUICK_FRONTEND_URL: `https://${ops.domains.frontend}`,
        }
      : {}),
  });

  const site = (await client.request("GET", sitePath))?.data ?? {};
  const crontab = retryCrontab({
    systemUser: site.system_user ?? ops.ploi.systemUser,
    domain: site.domain ?? ops.domains?.admin,
  });
  // Every page: Ploi lists 15 crontabs a page, and a shared server has more.
  const existing = findCrontab(await client.list("/crontabs"), crontab);
  return { client, sitePath, output, changed, crontab, existing };
}

// `gq ploi events [--dry-run]`. Resolves to an exit code.
export async function runEvents({ context, parsed, fetch, io, interactive }) {
  const ops = context.config;
  refuseOnCommerce(
    ops,
    "gq ploi events",
    "it has no publication events; gq ploi provision gives its CMS the storefront's proxy secret.",
  );
  if (!ops.ploi?.siteId) throw new Error("gq.ops.json ploi.siteId is required.");
  const secret = context.env[EVENT_SECRET]?.trim();
  if (!secret) {
    throw new Error(
      `${EVENT_SECRET} is missing; add it to Sigillo staging (openssl rand -hex 32) and run this through gq sigillo run staging.`,
    );
  }
  if (secret.length < MINIMUM_SECRET_LENGTH) {
    throw new Error(
      `${EVENT_SECRET} must be at least 32 characters; the Frontend refuses shorter ones.`,
    );
  }
  const consentToken = context.env[CONSENT_READ_TOKEN]?.trim() || undefined;
  if (consentToken && consentToken.length < MINIMUM_SECRET_LENGTH) {
    throw new Error(
      `${CONSENT_READ_TOKEN} must be at least 32 characters; the Frontend refuses shorter ones (gq frontend secrets replaces it).`,
    );
  }
  if (consentToken && !ops.domains?.frontend) {
    throw new Error("gq.ops.json domains.frontend is required to send the consent read token.");
  }
  const mirrored = [EVENT_SECRET, ...(consentToken ? [CMS_CONSENT_READ_TOKEN] : [])].join(", ");

  const ui = createReporter(io, interactive);
  ui.intro("Ploi · publication events");
  const { client, sitePath, output, changed, crontab, existing } = await inspectCmsEvents({
    ops,
    token: context.env.PLOI_API_TOKEN,
    secret,
    consentToken,
    fetch,
  });
  if (existing && existing.frequency !== crontab.frequency) {
    ui.warn(
      `The retry crontab runs at "${existing.frequency}", not every minute; retries are only as frequent.`,
    );
  }

  const plan = [
    ...changed.map((name) => `~ ${name}`),
    ...(existing ? [] : [`+ crontab (${crontab.user}, ${crontab.frequency}): ${crontab.command}`]),
  ];
  if (plan.length === 0) {
    ui.outro(`The Ploi site already has this Site's ${mirrored} and the delivery retry crontab.`);
    return 0;
  }
  ui.note(plan.join("\n"), "Plan (values not shown)");
  if (parsed.dryRun) {
    ui.outro("Dry run: nothing changed.");
    return 0;
  }
  if (changed.length > 0) {
    await client.request("PATCH", `${sitePath}/env`, { content: output });
  }
  if (!existing) await client.request("POST", "/crontabs", crontab);
  ui.outro(
    "Updated. The next release copies the .env into the CMS; then `wp gq-events check` there proves the Frontend accepts its events, and `wp gq-events delays` shows the retry scheduler's last run.",
  );
  return 0;
}
