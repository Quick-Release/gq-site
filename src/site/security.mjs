// `gq site check`'s security area, and the alert it can send when a check in
// it fails.
//
//   wp-salts   the production CMS's WordPress keys and salts, read from its
//              Ploi .env: each is set, isn't the env template's `replace-me`
//              and has at least 32 characters. Only names and lengths are
//              reported, never a value.
//   wp-core-checksums, wp-plugin-checksums, wp-plugins-themes, uploads-php
//              the production CMS's integrity and malware checks
//              (integrity.mjs, gq-platform ADR 0017).
//   composer-audit
//              known security advisories for apps/cms/composer.lock
//              (advisories.mjs).
//
// The alert (`gq site check --alert`) posts the failed security checks to a
// Discord webhook. Its URL is a fleet secret, GQ_SECURITY_DISCORD_WEBHOOK_URL,
// read at use from GQ Platform `ops` (gq-platform ADR 0013's pattern): never
// in a Site's Sigillo, the repository, argv or output. It is read only when
// there is something to send. The one copy outside `ops` is the Site's CI
// Worker's, which `gq ci deploy` sets from `ops` (as it does COMPOSER_AUTH)
// for the scheduled check (infra/ci/security.ts); gq uses it only when the
// command doesn't run under `gq sigillo run`.

import { registerSecret } from "../cli/secret-output.mjs";
import { parseDotenv } from "../dotenv-text.mjs";
import { createPloiServerClient } from "../ploi/server-client.mjs";
import { PLATFORM_LOCATION, platformSecrets } from "../sigillo/platform.mjs";
import { composerAuditReadiness } from "./advisories.mjs";
import { integrityReadiness } from "./integrity.mjs";
import { messageOf, notReady, ok } from "./readiness.mjs";

export const SECURITY_AREA = "security";

/** WordPress's authentication keys and salts (wp-config's eight). */
export const WP_SALTS = Object.freeze([
  "AUTH_KEY",
  "SECURE_AUTH_KEY",
  "LOGGED_IN_KEY",
  "NONCE_KEY",
  "AUTH_SALT",
  "SECURE_AUTH_SALT",
  "LOGGED_IN_SALT",
  "NONCE_SALT",
]);

export const WP_SALT_MIN_LENGTH = 32;

// The env templates' stand-in, which gq ploi provision replaces.
const PLACEHOLDER = "replace-me";

const THROUGH_SIGILLO = "run this through gq sigillo run staging (pnpm site:check)";

/**
 * What is wrong with the keys and salts of a CMS .env's text, one phrase per
 * name (names and lengths only), or [] when every one is set, real and long
 * enough.
 */
export function saltProblems(envText) {
  const env = parseDotenv(envText);
  const problems = [];
  for (const name of WP_SALTS) {
    const value = env[name]?.trim() ?? "";
    if (!value) problems.push(`${name} is missing`);
    else if (value === PLACEHOLDER) problems.push(`${name} is still the template's placeholder`);
    else if (value.length < WP_SALT_MIN_LENGTH) {
      problems.push(`${name} has ${value.length} characters`);
    }
  }
  return problems;
}

/** The production CMS's keys and salts, from its Ploi .env. Read-only. */
export async function saltsReadiness({ ops, env, fetch }) {
  const name = "wp-salts";
  const action =
    `set each in the Ploi site's .env to a random value of ${WP_SALT_MIN_LENGTH} or more ` +
    "characters (https://roots.io/salts.html), then release the CMS (pnpm push fix); everyone signs in again";
  const add = (check) => [{ area: SECURITY_AREA, ...check }];
  if (!env.PLOI_API_TOKEN || !ops.ploi?.serverId || !ops.ploi?.siteId) {
    return add(
      notReady(
        name,
        "the CMS's .env can't be read without PLOI_API_TOKEN and gq.ops.json ploi.serverId/siteId",
        `${THROUGH_SIGILLO} once pnpm ploi:provision has run`,
      ),
    );
  }
  let text;
  try {
    const client = createPloiServerClient({
      token: env.PLOI_API_TOKEN,
      serverId: ops.ploi.serverId,
      fetch,
    });
    const response = await client.request("GET", `/sites/${ops.ploi.siteId}/env`);
    text = response?.data ?? response?.env;
  } catch (error) {
    return add(notReady(name, `couldn't read the Ploi site's .env: ${messageOf(error)}`, "retry"));
  }
  if (typeof text !== "string" || !text.trim()) {
    return add(notReady(name, "the Ploi site has no .env yet", "run pnpm ploi:provision"));
  }
  const problems = saltProblems(text);
  return add(
    problems.length === 0
      ? ok(
          name,
          `the CMS's ${WP_SALTS.length} WordPress keys and salts are set, each ${WP_SALT_MIN_LENGTH}+ characters (values not shown)`,
        )
      : notReady(name, `${problems.join("; ")} (values not shown)`, action),
  );
}

/**
 * Every security check of the production Site (the Security area). `exec`
 * and `projectRoot` run composer audit in the Site's checkout.
 */
export async function securityReadiness({ ops, env, fetch, exec, projectRoot }) {
  return [
    ...(await saltsReadiness({ ops, env, fetch })),
    ...(await integrityReadiness({ ops, env, fetch, projectRoot })),
    ...(await composerAuditReadiness({ projectRoot, env, exec })),
  ];
}

// --- the alert -----------------------------------------------------------------

export const SECURITY_WEBHOOK_SECRET = "GQ_SECURITY_DISCORD_WEBHOOK_URL";

const WEBHOOK_HOSTS = new Set([
  "discord.com",
  "discordapp.com",
  "ptb.discord.com",
  "canary.discord.com",
]);

// Discord's limit on a message's content.
const DISCORD_CONTENT_LIMIT = 2000;

/** Whether `value` is a Discord webhook URL (checked without echoing it). */
export function isDiscordWebhookUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    WEBHOOK_HOSTS.has(url.hostname) &&
    /^\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+\/?$/u.test(url.pathname)
  );
}

/** The security checks of a readiness result that are not ready. */
export function failedSecurityChecks(checks) {
  return checks.filter((check) => check.area === SECURITY_AREA && check.status === "not-ready");
}

/** The Discord message for `failed` on the Site `ops` describes. */
export function securityAlertMessage(ops, failed) {
  const site = ops.domains?.admin ? `${ops.project} (${ops.domains.admin})` : ops.project;
  const lines = [
    `**Security check failed: ${site}**`,
    ...failed.map(({ name, detail }) => `- ${name}: ${detail}`),
    "Run `pnpm site:check` in the Site for the fix.",
  ];
  let content = lines.join("\n");
  if (content.length > DISCORD_CONTENT_LIMIT) {
    content = `${content.slice(0, DISCORD_CONTENT_LIMIT - 1)}…`;
  }
  return {
    content,
    username: "GETQUICK security",
    // Nobody is pinged by what a check's detail happens to contain.
    allowed_mentions: { parse: [] },
  };
}

/**
 * Posts `failed` to the fleet's security webhook. Resolves to null once
 * Discord accepted it, or to why it wasn't sent (never the URL, never
 * Sigillo's output). Never throws.
 */
export async function sendSecurityAlert({ ops, failed, context, env, exec, fetch }) {
  let url = workerWebhook(env);
  if (!url) {
    try {
      const platform = await platformSecrets({ context, env, exec });
      url = await platform.get(SECURITY_WEBHOOK_SECRET);
    } catch {
      return `${SECURITY_WEBHOOK_SECRET} couldn't be read from ${PLATFORM_LOCATION}: check your Sigillo login can read it`;
    }
  }
  if (!url) return `${PLATFORM_LOCATION} has no ${SECURITY_WEBHOOK_SECRET}`;
  if (!isDiscordWebhookUrl(url)) {
    return `${SECURITY_WEBHOOK_SECRET} in ${PLATFORM_LOCATION} isn't a Discord webhook URL (value not shown)`;
  }
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      signal: AbortSignal.timeout(30_000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(securityAlertMessage(ops, failed)),
    });
  } catch {
    return "Discord couldn't be reached";
  }
  if (!response.ok) return `Discord answered HTTP ${response.status}`;
  return null;
}

// The CI Worker's copy, which its scheduled check's step has in its
// environment. Under gq sigillo run (SIGILLO=1) a command reads GQ Platform
// ops instead, so a copy in a Site's Sigillo environment is never used.
function workerWebhook(env) {
  if (env.SIGILLO === "1") return undefined;
  const url = env[SECURITY_WEBHOOK_SECRET]?.trim();
  if (!url) return undefined;
  registerSecret(url);
  return url;
}
