// The Site's URL reference, infra/URLS.md (issue #227): every URL and
// Cloudflare resource the Site uses, rendered from gq.ops.json by gq sync as a
// fully generated file, so it is the same on every Site and can't drift from
// the manifest. Each section is a Markdown list the template places under its
// heading. A value the manifest doesn't have yet is shown as not set, naming
// the key that holds it, never as a guessed URL. Lists rather than tables, so
// the Site's formatter has no column widths to realign as values change.
import { DEFAULT_RETENTION_DAYS } from "../db/backups.mjs";
import { frontendWorker } from "../offboard/names.mjs";
import { artifactsJurisdiction, wordpressGraphqlUrl } from "../manifest/schema.mjs";

const DASHBOARD = "https://dash.cloudflare.com";

/**
 * The sections of infra/URLS.md for a validated manifest, by template value:
 * `infra.cms`, `infra.frontend`, `infra.staging`, `infra.dns`,
 * `infra.storage` and `infra.code`, each a Markdown list.
 */
export function infraReference(ops) {
  return {
    "infra.cms": lines(cmsLines(ops)),
    "infra.frontend": lines(frontendLines(ops)),
    "infra.staging": lines(stagingLines(ops)),
    "infra.dns": lines(dnsLines(ops)),
    "infra.storage": lines(storageLines(ops)),
    "infra.code": lines(codeLines(ops)),
  };
}

function lines(items) {
  return items.map((item) => `- ${item}`).join("\n");
}

const notSet = (key) => `_not set_ (\`${key}\` in gq.ops.json)`;
const url = (host, path = "") => `<https://${host}${path}>`;
const code = (value) => `\`${value}\``;

// A Cloudflare dashboard link under the Site's account, or nothing while
// cloudflare.accountId is unknown.
function dashboard(ops, label, path) {
  const account = ops.cloudflare?.accountId;
  return account === undefined ? "" : ` ([${label}](${DASHBOARD}/${account}/${path}))`;
}

function r2Bucket(ops, bucket) {
  return `${code(bucket)}${dashboard(ops, "R2 dashboard", `r2/default/buckets/${bucket}`)}`;
}

function worker(ops, name) {
  return `${code(name)}${dashboard(ops, "Workers dashboard", `workers/services/view/${name}/production`)}`;
}

function cmsLines(ops) {
  const admin = ops.domains?.admin;
  const stage = ops.ploi?.stage ?? "production";
  if (admin === undefined) return [`CMS: ${notSet("domains.admin")}`];
  const items = [
    `CMS (${stage}, \`ploi.stage\`): ${url(admin)}`,
    `WordPress admin: ${url(admin, "/wp/wp-admin/")}`,
  ];
  if (ops.variant === "content") items.push(`GraphQL: <${wordpressGraphqlUrl(ops)}>`);
  if (ops.preview !== undefined && ops.preview.cmsUrl !== `https://${admin}`) {
    items.push(`Draft preview CMS: <${ops.preview.cmsUrl}>`);
  }
  const { serverId, siteId } = ops.ploi ?? {};
  items.push(
    serverId !== undefined && siteId !== undefined
      ? `Ploi: [site ${siteId} on server ${serverId}](https://ploi.io/panel/servers/${serverId}/sites/${siteId})`
      : `Ploi: ${notSet(serverId === undefined ? "ploi.serverId" : "ploi.siteId")}`,
  );
  return items;
}

function frontendLines(ops) {
  const { frontend, frontendTarget, frontendProxy, docs } = ops.domains ?? {};
  const items = [
    `Frontend: ${frontend === undefined ? notSet("domains.frontend") : url(frontend)}`,
  ];
  if (frontendTarget !== undefined) {
    const through =
      frontendProxy === undefined
        ? "through Cloudflare for SaaS"
        : "through our reverse proxy (`domains.frontendProxy`)";
    items.push(
      `Worker Custom Domain: ${url(frontendTarget)}, which the Frontend reaches ${through}`,
    );
  }
  items.push(`Production Worker: ${worker(ops, frontendWorker(ops.project))}`);
  items.push(
    `Other stages: the Worker \`${frontendWorker(ops.project)}-<stage>\` on its workers.dev URL`,
  );
  if (docs !== undefined) items.push(`Docs: ${url(docs)}`);
  return items;
}

function stagingLines(ops) {
  const staging = ops.domains?.staging;
  return [
    `Staging CMS: ${staging?.admin === undefined ? notSet("domains.staging.admin") : url(staging.admin)}`,
    `Staging Frontend: ${
      staging?.frontend === undefined ? notSet("domains.staging.frontend") : url(staging.frontend)
    }`,
  ];
}

// Each hostname the Site uses, and where its DNS is: the Cloudflare zone, or
// dns.provider for one outside it.
function dnsLines(ops) {
  const zone = ops.cloudflare?.zoneName;
  const items = [];
  if (zone === undefined) items.push(`Cloudflare zone: ${notSet("cloudflare.zoneName")}`);
  else {
    const id =
      ops.cloudflare.zoneId === undefined ? "" : `, zone ID ${code(ops.cloudflare.zoneId)}`;
    items.push(
      `Cloudflare zone: ${code(zone)}${id}${dashboard(ops, "DNS records", `${zone}/dns/records`)}`,
    );
  }
  const elsewhere = ops.dns?.provider;
  if (elsewhere !== undefined) {
    const note = ops.dns.note === undefined ? "" : ` (${ops.dns.note})`;
    items.push(`DNS outside Cloudflare: ${elsewhere}${note}`);
  }
  const hosts = [
    ["domains.admin", ops.domains?.admin],
    ["domains.frontend", ops.domains?.frontend],
    ["domains.frontendTarget", ops.domains?.frontendTarget],
    ["domains.docs", ops.domains?.docs],
    ["domains.staging.admin", ops.domains?.staging?.admin],
    ["domains.staging.frontend", ops.domains?.staging?.frontend],
    ["media.domain", ops.media?.domain],
  ].filter(([, host]) => host !== undefined);
  for (const [key, host] of hosts) {
    let where;
    if (zone === undefined) where = "zone not set";
    else if (inZone(host, zone)) where = `Cloudflare (${code(zone)})`;
    else where = elsewhere ?? `outside Cloudflare, host ${notSet("dns.provider")}`;
    items.push(`${code(host)} (\`${key}\`): ${where}`);
  }
  return items;
}

function inZone(host, zone) {
  const name = host.toLowerCase();
  const apex = zone.toLowerCase();
  return name === apex || name.endsWith(`.${apex}`);
}

function storageLines(ops) {
  const items = [];
  if (ops.media === undefined) items.push(`Media: ${notSet("media")}`);
  else {
    items.push(`Media bucket: ${r2Bucket(ops, ops.media.bucket)}`);
    items.push(`Media URL: ${url(ops.media.domain)}`);
  }
  if (ops.backups === undefined) items.push(`Database backups: ${notSet("backups")}`);
  else {
    const prefix = ops.backups.prefix ?? "db/";
    const database = ops.ploi?.database ?? "<ploi.database>";
    const days = ops.backups.retentionDays ?? DEFAULT_RETENTION_DAYS;
    items.push(
      `Database backups bucket: ${r2Bucket(ops, ops.backups.bucket)}, under ${code(`${prefix}${database}/`)}, kept ${days} days`,
    );
  }
  if (ops.releases !== undefined) {
    const under = ops.releases.prefix === undefined ? "" : `, under ${code(ops.releases.prefix)}`;
    items.push(`CMS releases bucket: ${r2Bucket(ops, ops.releases.bucket)}${under}`);
  }
  if (ops.ci?.backupBucket !== undefined) {
    items.push(`CI backups bucket: ${r2Bucket(ops, ops.ci.backupBucket)}`);
  }
  return items;
}

function codeLines(ops) {
  const items = [];
  const account = ops.cloudflare?.accountId;
  items.push(
    account === undefined
      ? `Cloudflare account: ${notSet("cloudflare.accountId")}`
      : `Cloudflare account: ${code(account)} ([dashboard](${DASHBOARD}/${account}))`,
  );
  const repository = ops.github?.repository;
  if (repository !== undefined) items.push(`GitHub: <https://github.com/${repository}>`);
  if (ops.artifacts !== undefined) {
    items.push(
      `Artifacts: ${code(`${ops.artifacts.namespace}/${ops.artifacts.repo}`)} (${artifactsJurisdiction(ops)})`,
    );
  }
  if (ops.ci?.worker !== undefined) items.push(`CI Worker: ${worker(ops, ops.ci.worker)}`);
  return items;
}
