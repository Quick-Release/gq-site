// infra/URLS.md, the Site's URL reference (issue #227): gq sync renders it
// from gq.ops.json as a fully generated file, so every Site has it in one
// shape, and gq sync --check fails while it lags the manifest. Driven through
// run() against fixture sites.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { validateManifest } from "../../src/manifest/manifest.mjs";
import { createFixtureSite } from "../support/fixture-site.mjs";
import { hash, readSite } from "../support/generated-site.mjs";

const PATH = "infra/URLS.md";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const DASHBOARD = `https://dash.cloudflare.com/${ACCOUNT}`;

const CONTENT_SITE = JSON.parse(
  await readFile(new URL("../fixtures/manifests/content-site.v1.json", import.meta.url), "utf8"),
);

// A Site with every value the reference lists, its Frontend on the client's
// own DNS and a staging Site beside production.
const ACME = {
  schemaVersion: 1,
  project: "acme",
  variant: "content",
  domains: {
    admin: "acme-admin.bnq.pt",
    frontend: "www.acme.example",
    frontendTarget: "acme-fe.bnq.pt",
    docs: "acme-docs.bnq.pt",
    staging: { admin: "acme-admin-staging.bnq.pt", frontend: "acme-fe-staging.bnq.pt" },
  },
  dns: { provider: "Client: OVH", note: "ask the client's IT for changes" },
  ploi: { serverId: "12", siteId: "34", database: "acme", stage: "production" },
  media: { bucket: "acme-media", domain: "acme-media.bnq.pt" },
  backups: { bucket: "acme-db-backups", retentionDays: 90 },
  releases: { bucket: "acme-releases", prefix: "admin/" },
  artifacts: { namespace: "acme", repo: "acme" },
  ci: { worker: "acme-ci", backupBucket: "acme-ci-backups" },
  cloudflare: { accountId: ACCOUNT, zoneId: "zone-1", zoneName: "bnq.pt" },
  github: { repository: "Example/acme" },
};

async function synced(ops) {
  const site = await createFixtureSite({ ops });
  const result = await site.run(["sync"]);
  assert.equal(result.code, 0, result.stderr);
  return { site, reference: await readSite(site.root, PATH) };
}

test("gq sync writes the URL reference and records it in the lock", async () => {
  const { site, reference } = await synced(CONTENT_SITE);

  const lock = JSON.parse(await readSite(site.root, "gq.lock.json"));
  assert.equal(lock.files[PATH], hash(reference));
  assert.match(reference, /^# larkspur URLs$/mu);
  assert.match(
    reference,
    /^- CMS \(production, `ploi\.stage`\): <https:\/\/larkspur-admin\.bnq\.pt>$/mu,
  );
  assert.match(reference, /^- Frontend: <https:\/\/larkspur-fe\.bnq\.pt>$/mu);
  assert.match(reference, /^- Media URL: <https:\/\/larkspur-media\.bnq\.pt>$/mu);
  assert.match(
    reference,
    /^- Database backups bucket: `larkspur-releases` .*, under `db\/larkspur_staging\/`, kept 30 days$/mu,
  );
});

test("the reference lists every URL, bucket and DNS host of a fully described Site", async () => {
  const { reference } = await synced(ACME);

  for (const line of [
    "- CMS (production, `ploi.stage`): <https://acme-admin.bnq.pt>",
    "- WordPress admin: <https://acme-admin.bnq.pt/wp/wp-admin/>",
    "- GraphQL: <https://acme-admin.bnq.pt/wp/graphql>",
    "- Ploi: [site 34 on server 12](https://ploi.io/panel/servers/12/sites/34)",
    "- Frontend: <https://www.acme.example>",
    "- Worker Custom Domain: <https://acme-fe.bnq.pt>, which the Frontend reaches through Cloudflare for SaaS",
    `- Production Worker: \`acme-fe\` ([Workers dashboard](${DASHBOARD}/workers/services/view/acme-fe/production))`,
    "- Docs: <https://acme-docs.bnq.pt>",
    "- Staging CMS: <https://acme-admin-staging.bnq.pt>",
    "- Staging Frontend: <https://acme-fe-staging.bnq.pt>",
    `- Cloudflare zone: \`bnq.pt\`, zone ID \`zone-1\` ([DNS records](${DASHBOARD}/bnq.pt/dns/records))`,
    "- DNS outside Cloudflare: Client: OVH (ask the client's IT for changes)",
    "- `www.acme.example` (`domains.frontend`): Client: OVH",
    "- `acme-admin.bnq.pt` (`domains.admin`): Cloudflare (`bnq.pt`)",
    "- `acme-admin-staging.bnq.pt` (`domains.staging.admin`): Cloudflare (`bnq.pt`)",
    `- Media bucket: \`acme-media\` ([R2 dashboard](${DASHBOARD}/r2/default/buckets/acme-media))`,
    "- Media URL: <https://acme-media.bnq.pt>",
    `- Database backups bucket: \`acme-db-backups\` ([R2 dashboard](${DASHBOARD}/r2/default/buckets/acme-db-backups)), under \`db/acme/\`, kept 90 days`,
    `- CMS releases bucket: \`acme-releases\` ([R2 dashboard](${DASHBOARD}/r2/default/buckets/acme-releases)), under \`admin/\``,
    `- CI backups bucket: \`acme-ci-backups\` ([R2 dashboard](${DASHBOARD}/r2/default/buckets/acme-ci-backups))`,
    `- Cloudflare account: \`${ACCOUNT}\` ([dashboard](${DASHBOARD}))`,
    "- GitHub: <https://github.com/Example/acme>",
    "- Artifacts: `acme/acme` (eu)",
  ]) {
    assert.ok(reference.split("\n").includes(line), `missing: ${line}\n\n${reference}`);
  }
});

test("a value the manifest lacks is shown as not set, naming its key", async () => {
  const { reference } = await synced({
    schemaVersion: 1,
    project: "bare",
    variant: "commerce",
    domains: { admin: "bare-admin.example.test", frontend: "bare.other.test" },
    cloudflare: { zoneName: "example.test" },
  });

  for (const line of [
    "- Ploi: _not set_ (`ploi.serverId` in gq.ops.json)",
    "- Staging CMS: _not set_ (`domains.staging.admin` in gq.ops.json)",
    "- Media: _not set_ (`media` in gq.ops.json)",
    "- Database backups: _not set_ (`backups` in gq.ops.json)",
    "- Cloudflare account: _not set_ (`cloudflare.accountId` in gq.ops.json)",
    "- `bare.other.test` (`domains.frontend`): outside Cloudflare, host _not set_ (`dns.provider` in gq.ops.json)",
    "- Production Worker: `bare-fe`",
  ]) {
    assert.ok(reference.split("\n").includes(line), `missing: ${line}\n\n${reference}`);
  }
  // A commerce Site's CMS has no GraphQL endpoint of the content runtime's.
  assert.doesNotMatch(reference, /GraphQL/u);
  assert.doesNotMatch(reference, /undefined|<ploi\.|\{\{/u);
});

test("gq sync --check fails while the reference lags gq.ops.json, and a hand edit is refused", async () => {
  const { site } = await synced(ACME);

  await writeFile(
    join(site.root, "gq.ops.json"),
    `${JSON.stringify({ ...ACME, media: { ...ACME.media, domain: "media.acme.example" } }, null, 2)}\n`,
  );
  const stale = await site.run(["sync", "--check"]);
  assert.equal(stale.code, 1);
  assert.match(`${stale.stdout}${stale.stderr}`, /infra\/URLS\.md/u);
  assert.equal((await site.run(["sync"])).code, 0);
  assert.match(
    await readSite(site.root, PATH),
    /^- Media URL: <https:\/\/media\.acme\.example>$/mu,
  );
  assert.equal((await site.run(["sync", "--check"])).code, 0);

  await writeFile(join(site.root, PATH), "# Our own notes\n");
  const edited = await site.run(["sync"]);
  assert.equal(edited.code, 1);
  assert.match(edited.stderr, /Local edits to managed files: infra\/URLS\.md\./u);
});

test("domains.staging needs a hostname, and dns needs its provider", () => {
  const base = { schemaVersion: 1, project: "acme", variant: "content" };
  const domains = { admin: "a.test", frontend: "f.test" };

  assert.throws(
    () => validateManifest({ ...base, domains: { ...domains, staging: {} } }),
    /domains\.staging.*needs admin or frontend/su,
  );
  assert.throws(() => validateManifest({ ...base, dns: { note: "x" } }), /dns\.provider/u);
  assert.throws(
    () => validateManifest({ ...base, domains: { ...domains, staging: { cms: "s.test" } } }),
    /cms/u,
  );
  validateManifest({ ...base, domains: { ...domains, staging: { admin: "s.test" } } });
  validateManifest({ ...base, dns: { provider: "Client: OVH" } });
});
