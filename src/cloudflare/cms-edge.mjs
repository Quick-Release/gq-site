// The CMS's edge (gq-platform ADR 0017): its hostname proxied through
// Cloudflare, and a rate-limiting rule on WordPress's sign-in and XML-RPC,
// with the account's token-manager token:
//
//   1. with a 1-hour token deleted right after: proxy (orange-cloud) the
//      domains.admin A/AAAA/CNAME records in cloudflare.zoneId, refusing
//      while the zone's SSL/TLS mode is Off or Flexible, and add or update
//      the zone's `getquick-cms-login` rate-limiting rule (its limits fit
//      the zone's plan)
//   2. find or create "GETQUICK <PROJECT> CMS Edge Check" (Zone Read, DNS
//      Read and Zone WAF Read on that zone only), store it in Sigillo
//      `staging` as CLOUDFLARE_EDGE_CHECK_API_TOKEN: gq site check reads the
//      records and the rule with it
//
// Idempotent: a proxied record, and a rule that already limits wp-login.php
// (ours, as it should be, or one made by hand), are left alone. It never
// creates a DNS record: the CMS's points at its Ploi server, made by hand.
//
//   gq cloudflare cms-edge [--dry-run]

import { createReporter } from "../cli/reporter.mjs";
import { sigilloSecrets } from "../sigillo/commands.mjs";
import { createCloudflareAccountClient } from "./account-client.mjs";
import {
  applyToken,
  inspectTokens,
  managerToken,
  SECRETS_ENVIRONMENT,
  tokenName,
  withTemporaryToken,
  zonePolicy,
} from "./tokens.mjs";

export const EDGE_CHECK_SECRET = "CLOUDFLARE_EDGE_CHECK_API_TOKEN";
export const edgeCheckPermissions = ["Zone Read", "DNS Read", "Zone WAF Read"];
export const edgeSetupPermissions = [
  "Zone Read",
  "Zone Settings Read",
  "DNS Write",
  "Zone WAF Write",
];

export const LOGIN_RULE_REF = "getquick-cms-login";
export const RATE_LIMIT_PHASE = "/rulesets/phases/http_ratelimit/entrypoint";

// Bedrock serves WordPress from /wp; a request to the root paths is counted
// too, whatever answers it.
export const LOGIN_PATHS = Object.freeze([
  "/wp-login.php",
  "/wp/wp-login.php",
  "/xmlrpc.php",
  "/wp/xmlrpc.php",
]);

// Only Path is a field on every plan (a Free zone's rule can't name the host),
// so the rule counts these paths on any of the zone's hostnames. The
// Frontend serves none of them.
export const LOGIN_EXPRESSION = `(http.request.uri.path in {${LOGIN_PATHS.map((path) => `"${path}"`).join(" ")}})`;

// Per IP (and Cloudflare data centre, which every plan requires). A Free zone
// counts 10 seconds and blocks 10 seconds at most; any paid plan counts a
// minute and blocks ten. A sign-in with a second factor is about four
// requests.
const LIMITS = {
  free: { period: 10, requests_per_period: 5, mitigation_timeout: 10 },
  paid: { period: 60, requests_per_period: 10, mitigation_timeout: 600 },
};

const RECORD_TYPES = new Set(["A", "AAAA", "CNAME"]);

// What proxying changes for the CMS's view of its visitors.
export const PROXIED_IP_NOTE = [
  "Proxied, the CMS's REMOTE_ADDR is a Cloudflare edge address.",
  "gq-config's failed-login throttling trusts Cloudflare's published ranges and reads CF-Connecting-IP itself: nothing to do for it.",
  "Recommended for logs and other plugins: restore the visitor's address on the server (nginx real_ip with Cloudflare's ranges, real_ip_header CF-Connecting-IP).",
].join("\n");

/** The rule for a zone on `plan` (Cloudflare's `plan.legacy_id`). */
export function loginRule(plan) {
  return {
    ref: LOGIN_RULE_REF,
    description: "GETQUICK: rate-limit WordPress sign-in and XML-RPC (gq cloudflare cms-edge)",
    expression: LOGIN_EXPRESSION,
    action: "block",
    ratelimit: {
      characteristics: ["cf.colo.id", "ip.src"],
      ...(plan && plan !== "free" ? LIMITS.paid : LIMITS.free),
    },
    enabled: true,
  };
}

/**
 * The enabled rate-limiting rule of a zone's `http_ratelimit` entrypoint
 * (null when it has none) that limits WordPress's sign-in: ours by its ref,
 * else any whose expression names wp-login.php.
 */
export function loginRuleIn(entrypoint) {
  const rules = (entrypoint?.rules ?? []).filter(
    (rule) => rule.enabled !== false && rule.ratelimit,
  );
  return (
    rules.find((rule) => rule.ref === LOGIN_RULE_REF) ??
    rules.find((rule) => /wp-login\.php/u.test(rule.expression ?? "")) ??
    null
  );
}

/** The A/AAAA/CNAME records of `host` among a zone's `records`. */
export function hostRecords(records, host) {
  return (records ?? []).filter(
    (record) => RECORD_TYPES.has(record.type) && record.name?.toLowerCase() === host.toLowerCase(),
  );
}

function sameRule(existing, wanted) {
  const ratelimit = Object.fromEntries(
    Object.keys(wanted.ratelimit).map((key) => [key, existing.ratelimit?.[key]]),
  );
  return (
    existing.expression === wanted.expression &&
    existing.action === wanted.action &&
    existing.enabled !== false &&
    JSON.stringify(ratelimit) === JSON.stringify(wanted.ratelimit)
  );
}

/**
 * Adds or updates our rule in the zone's rate-limiting entrypoint (creating
 * the entrypoint when the zone has none); a rule made by hand that already
 * limits wp-login.php is left alone. Resolves to what it did.
 */
export async function ensureLoginRule(zone, plan) {
  const wanted = loginRule(plan);
  const entrypoint = await zone("GET", RATE_LIMIT_PHASE, undefined, { allowNotFound: true });
  if (!entrypoint) {
    await zone("PUT", RATE_LIMIT_PHASE, { rules: [wanted] });
    return "created";
  }
  const existing = loginRuleIn(entrypoint);
  if (existing && existing.ref !== LOGIN_RULE_REF) {
    return `exists (${existing.description || existing.id}, not changed)`;
  }
  const ours = (entrypoint.rules ?? []).find((rule) => rule.ref === LOGIN_RULE_REF);
  if (ours && sameRule(ours, wanted)) return "exists";
  try {
    if (ours) await zone("PATCH", `/rulesets/${entrypoint.id}/rules/${ours.id}`, wanted);
    else await zone("POST", `/rulesets/${entrypoint.id}/rules`, wanted);
  } catch (error) {
    throw new Error(
      `${error.message} (a Free zone has one rate-limiting rule, a Pro zone two: free one in Security → WAF → Rate limiting rules, or make it limit ${LOGIN_PATHS.join(", ")})`,
      { cause: error },
    );
  }
  return ours ? "updated" : "added";
}

/**
 * Proxies `host`'s A/AAAA/CNAME records. Refuses, changing nothing, when it
 * has none, when one can't be proxied, or when a record needs proxying while
 * the zone's SSL/TLS mode is Off or Flexible (Cloudflare would reach the CMS
 * over HTTP, and FORCE_SSL_ADMIN would loop). Resolves to what it did.
 */
export async function ensureProxied(zone, host) {
  const records = hostRecords(
    await zone("GET", `/dns_records?name=${encodeURIComponent(host)}`),
    host,
  );
  if (records.length === 0) {
    throw new Error(
      `the zone has no A, AAAA or CNAME record for ${host}: create the one pointing at the CMS's Ploi server, then re-run`,
    );
  }
  const unproxied = records.filter((record) => !record.proxied);
  if (unproxied.length === 0) return "already proxied";
  const blocked = unproxied.find((record) => record.proxiable === false);
  if (blocked) {
    throw new Error(`Cloudflare can't proxy ${host}'s ${blocked.type} record (${blocked.content})`);
  }
  const ssl = (await zone("GET", "/settings/ssl"))?.value;
  if (ssl === "off" || ssl === "flexible") {
    throw new Error(
      `the zone's SSL/TLS encryption mode is ${ssl}: set it to Full (strict) before ${host} is proxied, then re-run`,
    );
  }
  for (const record of unproxied) {
    await zone("PATCH", `/dns_records/${record.id}`, { proxied: true });
  }
  return `proxied (${unproxied.map((record) => record.type).join(", ")})`;
}

export function edgeCheckTokenSpec({ project, zoneId }) {
  return {
    name: tokenName(project, "CMS Edge Check"),
    secrets: [EDGE_CHECK_SECRET],
    permissions: edgeCheckPermissions,
    policies: (groups) => [zonePolicy(zoneId, edgeCheckPermissions, groups)],
    values: async (token) => ({ [EDGE_CHECK_SECRET]: token.value }),
  };
}

// `gq cloudflare cms-edge [--dry-run]`. Resolves to an exit code.
export async function runCmsEdge({ context, parsed, env, fetch, exec, io, interactive }) {
  const ops = context.config;
  const host = ops.domains?.admin;
  const { accountId, zoneId, zoneName } = ops.cloudflare ?? {};
  if (!host || !accountId || !zoneId) {
    throw new Error("gq.ops.json domains.admin and cloudflare.accountId/zoneId are required.");
  }
  if (zoneName && host !== zoneName && !host.endsWith(`.${zoneName}`)) {
    throw new Error(
      `domains.admin (${host}) isn't in cloudflare.zoneName (${zoneName}): its DNS is elsewhere, so gq can't proxy it or limit its sign-in. gq-config's failed-login throttling is its only limit.`,
    );
  }
  const token = managerToken(context, "cloudflare cms-edge");
  const request = createCloudflareAccountClient({ token, accountId, fetch });
  const secrets = await sigilloSecrets({ context, env, exec }, SECRETS_ENVIRONMENT);
  const spec = edgeCheckTokenSpec({ project: ops.project, zoneId });

  const ui = createReporter(io, interactive);
  ui.intro(`CMS edge · ${host}`);
  const spin = ui.spinner();
  spin.start("Inspecting Cloudflare and Sigillo");
  let planned;
  try {
    [planned] = await inspectTokens(request, secrets, [spec]);
  } catch (error) {
    spin.error("Could not inspect");
    throw error;
  }
  spin.stop("Inspected");

  ui.note(
    [
      `• ${host}'s DNS records proxied through Cloudflare if they aren't (never while SSL/TLS is Off or Flexible) (1-hour token, deleted after)`,
      `• rate-limiting rule ${LOGIN_RULE_REF} on ${LOGIN_PATHS.join(", ")}, per IP: added or updated unless one already limits wp-login.php`,
      {
        ok: `✓ ${spec.name} exists and Sigillo ${secrets.name} has ${EDGE_CHECK_SECRET}`,
        update: `~ ${spec.name} exists: add ${planned.missing.join(", ")} to it (its value is kept)`,
        create: `+ create ${spec.name} (read-only, zone ${zoneName ?? zoneId}), store ${EDGE_CHECK_SECRET} in Sigillo ${secrets.name}`,
        roll: `~ ${spec.name} exists but Sigillo has no value: roll it and store it`,
      }[planned.plan],
    ].join("\n"),
    "Plan",
  );
  if (parsed.dryRun) {
    ui.outro("Dry run: nothing changed.");
    return 0;
  }

  const step = ui.spinner();
  step.start(`Checking ${host}`);
  try {
    const groups = await request("GET", "/tokens/permission_groups");
    const { proxy, rule } = await withTemporaryToken(
      request,
      {
        name: tokenName(ops.project, "CMS edge setup (temporary)"),
        accountId,
        zoneId,
        policies: [zonePolicy(zoneId, edgeSetupPermissions, groups)],
        fetch,
      },
      async (_setup, zone) => {
        const plan = (await zone("GET", ""))?.plan?.legacy_id;
        return { proxy: await ensureProxied(zone, host), rule: await ensureLoginRule(zone, plan) };
      },
    );
    step.message(`Storing ${EDGE_CHECK_SECRET} in Sigillo ${secrets.name}`);
    await applyToken(request, secrets, planned, groups);
    step.stop(
      `${host} ${proxy}; sign-in rate limit ${rule}; ${EDGE_CHECK_SECRET} in Sigillo ${secrets.name}`,
    );
  } catch (error) {
    step.error("Failed");
    throw error;
  }
  ui.note(PROXIED_IP_NOTE, "Visitors' addresses");
  ui.outro(
    "Next: pnpm ci:deploy (the daily security check reads the zone with the new token), then pnpm site:check",
  );
  return 0;
}
