// `gq site check`'s security area, and the alert it can send when a check in
// it fails.
//
//   wp-salts          the production CMS's WordPress keys and salts, read
//                     from its Ploi .env: each is set, isn't the env
//                     template's `replace-me` and has at least 32 characters.
//                     Only names and lengths are reported, never a value.
//   db-grants         what the CMS's database user may do, as MySQL/MariaDB
//                     tells it (SHOW GRANTS FOR CURRENT_USER(), through a
//                     Ploi one-off script that only reads them): a global
//                     privilege, one on another database or WITH GRANT OPTION
//                     fails; more than WordPress needs on its own database
//                     (Ploi's ALL PRIVILEGES) warns. The script strips each
//                     grant to its privileges and target on the server, so
//                     no user, host or password hash leaves it.
//   cms-proxied       domains.admin's DNS records in cloudflare.zoneId are
//                     proxied through Cloudflare (orange-cloud), so its
//                     origin is hidden and the zone's rules apply.
//   login-rate-limit  the zone has an enabled rate-limiting rule on
//                     wp-login.php (gq cloudflare cms-edge adds one, which
//                     also covers xmlrpc.php).
//
// The Cloudflare checks read with CLOUDFLARE_EDGE_CHECK_API_TOKEN (Zone, DNS
// and WAF read on the zone only), which gq cloudflare cms-edge stores in
// Sigillo staging.
//
// The alert (`gq site check --alert`) posts the failed security checks to a
// Discord webhook. Its URL is a fleet secret, GQ_SECURITY_DISCORD_WEBHOOK_URL,
// read at use from GQ Platform `ops` (gq-platform ADR 0013's pattern): never
// in a Site's Sigillo, the repository, argv or output. It is read only when
// there is something to send.

import { CMS_PATH } from "../cms/local.mjs";
import {
  EDGE_CHECK_SECRET,
  hostRecords,
  loginRuleIn,
  RATE_LIMIT_PHASE,
} from "../cloudflare/cms-edge.mjs";
import { createCloudflareZoneClient } from "../cloudflare/account-client.mjs";
import { runServerScript, shellQuote, sitePath } from "../db/sync.mjs";
import { parseDotenv } from "../dotenv-text.mjs";
import { createPloiServerClient } from "../ploi/server-client.mjs";
import { PLATFORM_LOCATION, platformSecrets } from "../sigillo/platform.mjs";
import { messageOf, notReady, ok, warn } from "./readiness.mjs";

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

const inArea = (check) => ({ area: SECURITY_AREA, ...check });

/**
 * Every security check of the production Site `ops` describes. The CMS's
 * .env is read once, for the salts and the database's name.
 */
export async function securityReadiness({ ops, env, fetch, pollMs }) {
  const cmsEnv = await readCmsEnv({ ops, env, fetch });
  return [
    saltsCheck(cmsEnv),
    await grantsCheck({ ops, env, fetch, cmsEnv, pollMs }),
    ...(await edgeChecks({ ops, env, fetch })),
  ].map(inArea);
}

/** The production CMS's keys and salts alone, from its Ploi .env. Read-only. */
export async function saltsReadiness({ ops, env, fetch }) {
  return [inArea(saltsCheck(await readCmsEnv({ ops, env, fetch })))];
}

// The Ploi site's .env as { text }, or why it can't be read as
// { problem: [detail, action] }.
async function readCmsEnv({ ops, env, fetch }) {
  if (!env.PLOI_API_TOKEN || !ops.ploi?.serverId || !ops.ploi?.siteId) {
    return {
      problem: [
        "the CMS's .env can't be read without PLOI_API_TOKEN and gq.ops.json ploi.serverId/siteId",
        `${THROUGH_SIGILLO} once pnpm ploi:provision has run`,
      ],
    };
  }
  let text;
  try {
    const response = await ploiClient(ops, env, fetch).request(
      "GET",
      `/sites/${ops.ploi.siteId}/env`,
    );
    text = response?.data ?? response?.env;
  } catch (error) {
    return { problem: [`couldn't read the Ploi site's .env: ${messageOf(error)}`, "retry"] };
  }
  if (typeof text !== "string" || !text.trim()) {
    return { problem: ["the Ploi site has no .env yet", "run pnpm ploi:provision"] };
  }
  return { text };
}

function ploiClient(ops, env, fetch) {
  return createPloiServerClient({ token: env.PLOI_API_TOKEN, serverId: ops.ploi.serverId, fetch });
}

// --- keys and salts ------------------------------------------------------------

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

function saltsCheck(cmsEnv) {
  const name = "wp-salts";
  if (cmsEnv.problem) return notReady(name, ...cmsEnv.problem);
  const problems = saltProblems(cmsEnv.text);
  return problems.length === 0
    ? ok(
        name,
        `the CMS's ${WP_SALTS.length} WordPress keys and salts are set, each ${WP_SALT_MIN_LENGTH}+ characters (values not shown)`,
      )
    : notReady(
        name,
        `${problems.join("; ")} (values not shown)`,
        `set each in the Ploi site's .env to a random value of ${WP_SALT_MIN_LENGTH} or more ` +
          "characters (https://roots.io/salts.html), then release the CMS (pnpm push fix); everyone signs in again",
      );
}

// --- the database user's grants ------------------------------------------------

/**
 * What WordPress, its plugins and `wp db export` use on the CMS's own
 * database: core's tables and upgrades (dbDelta) need the first eight; the
 * rest are harmless there, and some plugins or dumps use them.
 */
export const WORDPRESS_PRIVILEGES = Object.freeze([
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
  "CREATE",
  "DROP",
  "ALTER",
  "INDEX",
]);
const TOLERATED_PRIVILEGES = new Set([
  ...WORDPRESS_PRIVILEGES,
  "USAGE",
  "CREATE TEMPORARY TABLES",
  "LOCK TABLES",
  "REFERENCES",
  "CREATE VIEW",
  "SHOW VIEW",
  "TRIGGER",
]);

export const GRANTS_MARKER = "GQ_DB_GRANTS";

// Each grant becomes `GRANT <privileges> ON <target>` (plus ` WITH GRANT
// OPTION` when it has it), a role grant `GRANT ROLE`, anything else
// `UNKNOWN`: whom it is to, how they authenticate and any password hash
// never leave the server, nor reach Ploi's script log.
const STRIP_GRANTS = [
  "s/^(GRANT .+ ON ((PROCEDURE|FUNCTION|TABLE) )?[^ ]+) TO .* WITH GRANT OPTION.*$/\\1 WITH GRANT OPTION/",
  "t",
  "s/^(GRANT .+ ON ((PROCEDURE|FUNCTION|TABLE) )?[^ ]+) TO .*$/\\1/",
  "t",
  "s/^GRANT .*$/GRANT ROLE/",
  "t",
  "s/^.*$/UNKNOWN/",
];

/** The one-off script that lists the CMS database user's grants, stripped. */
export function grantsScript(path) {
  const sed = STRIP_GRANTS.map((expression) => `-e ${shellQuote(expression)}`).join(" ");
  return `set -euo pipefail
cd ${shellQuote(`${path}/${CMS_PATH}`)}
grants="$(wp db query 'SHOW GRANTS FOR CURRENT_USER()' --skip-column-names | sed -E ${sed})"
echo "${GRANTS_MARKER}=begin"
printf '%s\\n' "$grants"
echo "${GRANTS_MARKER}=end"
`;
}

/** The stripped grant lines between the script's markers, or null without both. */
export function grantLines(output) {
  const match = new RegExp(
    `^${GRANTS_MARKER}=begin\\n([\\s\\S]*?)^${GRANTS_MARKER}=end$`,
    "mu",
  ).exec(output ?? "");
  if (!match) return null;
  return match[1]
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line === "UNKNOWN" || line.startsWith("GRANT "));
}

function unquote(name) {
  return name.replace(/^[`'"]|[`'"]$/gu, "").replace(/\\([_%])/gu, "$1");
}

/**
 * One stripped grant line as { privileges, target, database, global,
 * grantOption }, or { opaque: line } for a role or a line gq can't read.
 */
export function parseGrant(line) {
  const match =
    /^GRANT (.+) ON (?:(?:PROCEDURE|FUNCTION|TABLE) )?(\S+)( WITH GRANT OPTION)?$/u.exec(line);
  if (!match) return { opaque: line };
  const privileges = match[1]
    .replace(/\s*\([^)]*\)/gu, "")
    .split(",")
    .map((privilege) => privilege.trim().toUpperCase())
    .filter(Boolean)
    .map((privilege) => (privilege === "ALL" ? "ALL PRIVILEGES" : privilege));
  const target = match[2];
  const dot = /^((?:`[^`]*`)|(?:'[^']*')|[^.]*)\.(.*)$/u.exec(target);
  const database = dot ? unquote(dot[1]) : null;
  return {
    privileges,
    target,
    database,
    global: database === "*",
    grantOption: Boolean(match[3]),
  };
}

/**
 * What is wrong with a database user's grants, given the CMS's database:
 * { fail: [...], warn: [...], own: [...privileges on it] }, each phrase naming
 * privileges and targets only.
 */
export function grantProblems(lines, database) {
  const fail = [];
  const warnings = [];
  const own = new Set();
  for (const line of lines) {
    const grant = parseGrant(line);
    if (grant.opaque) {
      warnings.push(
        grant.opaque === "GRANT ROLE"
          ? "it is granted a role, whose privileges gq doesn't read"
          : "a grant gq can't read",
      );
      continue;
    }
    const real = grant.privileges.filter((privilege) => privilege !== "USAGE");
    if (grant.privileges.includes("PROXY")) {
      fail.push(`PROXY on ${grant.target}`);
    } else if (grant.global) {
      if (real.length > 0) fail.push(`global ${real.join(", ")} on *.*`);
    } else if (grant.database !== database) {
      if (real.length > 0) fail.push(`${real.join(", ")} on another database, ${grant.target}`);
    } else {
      for (const privilege of real) own.add(privilege);
    }
    if (grant.grantOption) fail.push(`WITH GRANT OPTION on ${grant.target}`);
  }
  const extra = [...own].filter((privilege) => !TOLERATED_PRIVILEGES.has(privilege));
  if (extra.length > 0) {
    warnings.push(`${extra.join(", ")} on ${database}, more than WordPress needs`);
  }
  return { fail, warn: warnings, own: [...own] };
}

async function grantsCheck({ ops, env, fetch, cmsEnv, pollMs = 3000 }) {
  const name = "db-grants";
  if (cmsEnv.problem) return notReady(name, ...cmsEnv.problem);
  const database = parseDotenv(cmsEnv.text).DB_NAME?.trim();
  if (!database) {
    return notReady(name, "the CMS's .env has no DB_NAME", "run pnpm ploi:provision");
  }
  let lines;
  try {
    const client = ploiClient(ops, env, fetch);
    const host = await cmsHost(client, ops);
    const execution = await runServerScript(client, grantsScript(host.path), {
      user: host.user,
      what: "the grants script",
      pollMs,
      timeoutMs: 180_000,
    });
    lines = execution.exit_code === 0 ? grantLines(execution.output) : null;
    if (!lines) {
      return notReady(
        name,
        `the grants script on the CMS's server failed (exit ${execution.exit_code}), so the database user's privileges are unknown`,
        "check that wp-cli reaches the database on the server, then retry",
      );
    }
  } catch (error) {
    return notReady(name, `couldn't list the database user's grants: ${messageOf(error)}`, "retry");
  }
  const problems = grantProblems(lines, database);
  const narrow =
    `give the CMS's database user (DB_USER) only ${WORDPRESS_PRIVILEGES.join(", ")} on ${database}.* ` +
    "and nothing global: as the server's MySQL root, REVOKE what is extra (SHOW GRANTS lists it), then FLUSH PRIVILEGES";
  if (problems.fail.length > 0) {
    return notReady(
      name,
      `the CMS's database user has ${problems.fail.join("; ")} (privileges only, no credentials shown)`,
      narrow,
    );
  }
  if (problems.warn.length > 0) {
    return warn(name, `the CMS's database user: ${problems.warn.join("; ")}`, narrow);
  }
  return ok(
    name,
    `the CMS's database user has ${problems.own.join(", ") || "no privileges"} on ${database} only, nothing global`,
  );
}

// The CMS's system user and site path: gq.ops.json, else its Ploi site.
async function cmsHost(client, ops) {
  const domain = ops.domains.admin;
  if (ops.ploi.systemUser) {
    return {
      user: ops.ploi.systemUser,
      path: sitePath({
        systemUser: ops.ploi.systemUser,
        domain,
        projectRoot: ops.ploi.projectRoot,
      }),
    };
  }
  const site = (await client.request("GET", `/sites/${ops.ploi.siteId}`))?.data ?? {};
  if (!site.system_user) throw new Error(`Ploi site ${ops.ploi.siteId} names no system user`);
  return {
    user: site.system_user,
    path: sitePath({ systemUser: site.system_user, domain, projectRoot: site.project_root ?? "/" }),
  };
}

// --- the CMS's edge (Cloudflare) -------------------------------------------------

const EDGE_ACTION =
  "gq sigillo run operations -- gq cloudflare cms-edge (with the token-manager token), then check again";

async function edgeChecks({ ops, env, fetch }) {
  const host = ops.domains.admin;
  const { zoneId, zoneName } = ops.cloudflare ?? {};
  const both = (make, ...args) => [make("cms-proxied", ...args), make("login-rate-limit", ...args)];
  if (zoneName && host !== zoneName && !host.endsWith(`.${zoneName}`)) {
    return both(
      warn,
      `${host} isn't in the Site's Cloudflare zone (${zoneName}), so no edge rule limits its sign-in: gq-config's failed-login throttling is its only limit`,
      "move the CMS's hostname into the zone, or keep gq-config's throttling on",
    );
  }
  if (!zoneId) {
    return both(
      notReady,
      "gq.ops.json has no cloudflare.zoneId, so the CMS's edge can't be checked",
      `fill it in (docs/guides/provisioning.md), then ${EDGE_ACTION}`,
    );
  }
  const token = env[EDGE_CHECK_SECRET]?.trim();
  if (!token) {
    return both(
      notReady,
      `the CMS's edge can't be read without ${EDGE_CHECK_SECRET}`,
      `${EDGE_ACTION}; ${THROUGH_SIGILLO}`,
    );
  }
  const zone = createCloudflareZoneClient({ token, zoneId, fetch });
  return [await proxiedCheck(zone, host), await rateLimitCheck(zone)];
}

async function proxiedCheck(zone, host) {
  const name = "cms-proxied";
  let records;
  try {
    records = hostRecords(await zone("GET", `/dns_records?name=${encodeURIComponent(host)}`), host);
  } catch (error) {
    return notReady(name, `couldn't read ${host}'s DNS records: ${messageOf(error)}`, "retry");
  }
  if (records.length === 0) {
    return notReady(
      name,
      `the zone has no A, AAAA or CNAME record for ${host}`,
      `create the one pointing at the CMS's Ploi server, then ${EDGE_ACTION}`,
    );
  }
  const direct = records.filter((record) => !record.proxied);
  if (direct.length > 0) {
    return notReady(
      name,
      `${host}'s ${direct.map((record) => record.type).join(", ")} record is DNS only: the CMS's server is reached directly, its address is public and no Cloudflare rule applies`,
      EDGE_ACTION,
    );
  }
  return ok(name, `${host} is proxied through Cloudflare`);
}

async function rateLimitCheck(zone) {
  const name = "login-rate-limit";
  let entrypoint;
  try {
    entrypoint = await zone("GET", RATE_LIMIT_PHASE, undefined, { allowNotFound: true });
  } catch (error) {
    return notReady(
      name,
      `couldn't read the zone's rate-limiting rules: ${messageOf(error)}`,
      "retry",
    );
  }
  const rule = loginRuleIn(entrypoint);
  if (!rule) {
    return notReady(
      name,
      "no enabled rate-limiting rule in the zone limits wp-login.php: password guessing reaches WordPress unthrottled at the edge",
      EDGE_ACTION,
    );
  }
  const { period, requests_per_period: requests, mitigation_timeout: timeout } = rule.ratelimit;
  const xmlrpc = /xmlrpc\.php/u.test(rule.expression ?? "");
  return ok(
    name,
    `${rule.description || rule.ref || "a rule"}: ${requests} requests per ${period}s per IP on wp-login.php${xmlrpc ? " and xmlrpc.php" : ""}, then ${rule.action} for ${timeout}s`,
  );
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
  let url;
  try {
    const platform = await platformSecrets({ context, env, exec });
    url = await platform.get(SECURITY_WEBHOOK_SECRET);
  } catch {
    return `${SECURITY_WEBHOOK_SECRET} couldn't be read from ${PLATFORM_LOCATION}: check your Sigillo login can read it`;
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
