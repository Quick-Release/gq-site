// The scheduled security check (gq-platform ADR 0017) at the run() seam, as
// the CI Worker's SecurityCheck Workflow runs it (infra/ci/security.ts):
// `gq site check --security --alert` with only the Worker's PLOI_API_TOKEN,
// COMPOSER_AUTH, CLOUDFLARE_EDGE_CHECK_API_TOKEN, BACKUPS_R2_* and
// GQ_SECURITY_DISCORD_WEBHOOK_URL, no Sigillo. Ploi (the CMS's .env and its
// one-off scripts), Cloudflare's zone, the backups bucket, Composer and
// Discord are stand-ins;
// nothing here reaches the network.
import assert from "node:assert/strict";
import test from "node:test";

import { auditCheck, parseComposerAudit } from "../../src/site/advisories.mjs";
import { securityCheckSchedule } from "../../src/site/schedule.mjs";
import {
  answerBackups,
  BACKUPS_BUCKET,
  BACKUPS_OPS,
  BACKUPS_SECRETS,
  backupObjects,
} from "../support/backups-bucket.mjs";
import { createFixtureSite, recordingExec, recordingFetch } from "../support/fixture-site.mjs";
import {
  CHECKOUT_FILES,
  cleanIntegrity,
  composerAudit,
  ploiScripts,
} from "../support/security-checks.mjs";
import { EDGE_CHECK_TOKEN, securityResponse, securityState } from "../support/security-world.mjs";

const OPS = Object.freeze({
  schemaVersion: 1,
  project: "fixture",
  variant: "content",
  domains: { admin: "admin.example.test", frontend: "www.example.test" },
  ploi: { serverId: "12", siteId: "34", systemUser: "fixture", database: "fixture_db" },
  cloudflare: { accountId: "account-1", zoneId: "zone-1", zoneName: "example.test" },
  ...BACKUPS_OPS,
  sigillo: {
    apiUrl: "https://secrets.example.test",
    projectId: "PROJECT123",
    environments: { local: "dev", staging: "staging" },
  },
});

const WEBHOOK = "https://discord.com/api/webhooks/123456789012345678/worker-hook_0123";

// What the Workflow's step has: the Worker's secrets, no Sigillo.
const WORKER_ENV = Object.freeze({
  PLOI_API_TOKEN: "ploi-secret-token",
  COMPOSER_AUTH: '{"http-basic":{"proxy.composer.getquick.io":{"username":"u","password":"p"}}}',
  GQ_SECURITY_DISCORD_WEBHOOK_URL: WEBHOOK,
  CLOUDFLARE_EDGE_CHECK_API_TOKEN: EDGE_CHECK_TOKEN,
  ...BACKUPS_SECRETS,
});

const SALTS = [
  "DB_NAME='fixture'",
  ...[
    "AUTH_KEY",
    "SECURE_AUTH_KEY",
    "LOGGED_IN_KEY",
    "NONCE_KEY",
    "AUTH_SALT",
    "SECURE_AUTH_SALT",
    "LOGGED_IN_SALT",
    "NONCE_SALT",
  ].map(
    (name, index) => `${name}='${`salt${index}-${"0123456789abcdef".repeat(4)}`.slice(0, 64)}'`,
  ),
].join("\n");

const ADVISORY = Object.freeze({
  "guzzlehttp/psr7": [
    {
      advisoryId: "PKSA-vznr-tgp9-fd7d",
      packageName: "guzzlehttp/psr7",
      affectedVersions: "<2.12.3",
      title: "guzzlehttp/psr7: Host Confusion via Weak URI Host Validation",
      cve: "CVE-2026-59882",
      link: "https://github.com/advisories/GHSA-c2w2-prh8-qm98",
      severity: "medium",
    },
  ],
});

function world(overrides = {}) {
  const state = {
    integrity: cleanIntegrity(),
    scripts: [],
    advisories: {},
    alerts: [],
    backups: backupObjects({ database: "fixture_db" }),
    ...securityState({ host: "admin.example.test", database: "fixture" }),
    ...overrides,
  };
  const scripts = ploiScripts(state, { project: "fixture" });
  const fetch = recordingFetch((request) => {
    const { method, url, headers, body } = request;
    const edge = securityResponse(state, request, { zone: "zone-1" });
    if (edge !== undefined) return edge;
    const { hostname, pathname } = new URL(url);
    if (
      hostname === "account-1.r2.cloudflarestorage.com" &&
      pathname.startsWith(`/${BACKUPS_BUCKET}`)
    ) {
      return answerBackups({ method, url, headers, body }, state.backups);
    }
    if (hostname === "ploi.io") {
      assert.equal(headers.Authorization, `Bearer ${WORKER_ENV.PLOI_API_TOKEN}`);
      if (method === "GET" && pathname === "/api/servers/12/sites/34/env") {
        return { data: `${SALTS}\n` };
      }
      if (method === "GET" && pathname === "/api/servers/12/sites/34") {
        return { data: { system_user: "fixture", domain: "admin.example.test" } };
      }
      const script = scripts({ method, pathname, body });
      if (script) return script;
    }
    if (hostname === "discord.com") {
      state.alerts.push({ url, body: JSON.parse(body) });
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  });
  const audit = composerAudit(state);
  const exec = recordingExec((call) => audit(call) ?? { code: 1, stderr: "not stubbed" });
  return { fetch, exec, state };
}

async function scheduled(overrides = {}, { env = WORKER_ENV, ops = OPS, files = {}, argv } = {}) {
  const fixture = await createFixtureSite({ ops, files: { ...CHECKOUT_FILES, ...files } });
  const { fetch, exec, state } = world(overrides);
  const result = await fixture.run(argv ?? ["site", "check", "--security", "--alert", "--json"], {
    env,
    fetch,
    exec,
  });
  return { ...result, fetch, exec, state, fixture };
}

const byName = (stdout) =>
  Object.fromEntries(JSON.parse(stdout).checks.map((check) => [check.name, check]));

test("--security runs only the Security area, with the Worker's secrets", async () => {
  const { code, stdout, stderr, fetch, exec, state } = await scheduled();

  assert.equal(code, 0, stderr);
  const report = JSON.parse(stdout);
  assert.equal(report.scope, "security");
  assert.deepEqual(
    report.checks.map(({ area, name, status }) => [area, name, status]),
    [
      ["security", "wp-salts", "ok"],
      ["security", "wp-core-checksums", "ok"],
      ["security", "wp-plugin-checksums", "ok"],
      ["security", "wp-plugins-themes", "ok"],
      ["security", "uploads-php", "ok"],
      ["security", "db-grants", "ok"],
      ["security", "composer-audit", "ok"],
      ["security", "cms-proxied", "ok"],
      ["security", "login-rate-limit", "ok"],
      ["security", "db-backup", "ok"],
      ["security", "db-restore-test", "ok"],
    ],
  );
  // Only Ploi, the zone and the backups bucket: no CMS, Frontend, media or
  // Discord request.
  assert.ok(
    fetch.requests.every(({ url }) => {
      const { hostname, pathname } = new URL(url);
      return (
        ["ploi.io", "api.cloudflare.com"].includes(hostname) ||
        (hostname === "account-1.r2.cloudflarestorage.com" &&
          pathname.startsWith(`/${BACKUPS_BUCKET}`))
      );
    }),
  );
  assert.deepEqual(state.alerts, []);
  // composer audit on the Site's lock, with Composer's login, and nothing else run.
  assert.deepEqual(
    exec.calls.map(({ command, args, cwd }) => [
      command,
      args.join(" "),
      cwd.endsWith("/apps/cms"),
    ]),
    [["composer", "audit --locked --no-dev --format=json --no-interaction", true]],
  );
  assert.equal(exec.calls[0].env.COMPOSER_AUTH, WORKER_ENV.COMPOSER_AUTH);
  // One read-only script, integrity and grants, as the CMS's system user.
  assert.equal(state.scripts.length, 1);
  assert.match(state.scripts[0].content, /SHOW GRANTS FOR CURRENT_USER\(\)/u);
  assert.equal(state.scripts[0].user, "fixture");
  assert.match(
    state.scripts[0].content,
    /^cd '\/home\/fixture\/admin\.example\.test\/apps\/cms'/mu,
  );
});

test("the text report names the scope and the Security area", async () => {
  const { code, stdout } = await scheduled({}, { argv: ["site", "check", "--security"] });

  assert.equal(code, 0);
  assert.match(stdout, /^Site readiness \(production, security checks only\)$/mu);
  assert.match(stdout, /^Security:$/mu);
  assert.match(stdout, /^The security checks pass\.$/mu);
});

test("a compromised CMS and a vulnerable lock alert through the Worker's webhook, with no Sigillo", async () => {
  const integrity = cleanIntegrity();
  integrity.entries.plugins.push("wp-file-manager/");
  integrity.uploads = { count: 1, files: ["2026/11/photo.jpg.php"] };
  const { code, stdout, stderr, exec, state } = await scheduled({
    integrity,
    advisories: ADVISORY,
  });

  assert.equal(code, 1);
  const checks = byName(stdout);
  assert.equal(checks["wp-plugins-themes"].status, "not-ready");
  assert.equal(checks["uploads-php"].status, "not-ready");
  assert.equal(checks["composer-audit"].status, "not-ready");
  assert.match(
    checks["composer-audit"].detail,
    /^composer audit finds 1 security advisory in 1 package: guzzlehttp\/psr7: CVE-2026-59882 \(medium\)$/u,
  );
  assert.match(checks["composer-audit"].action, /pnpm cms:composer:update guzzlehttp\/psr7/u);

  assert.equal(state.alerts.length, 1);
  assert.equal(state.alerts[0].url, WEBHOOK);
  const { content } = state.alerts[0].body;
  assert.match(content, /^- wp-plugins-themes: web\/app\/plugins has wp-file-manager/mu);
  assert.match(
    content,
    /^- uploads-php: web\/app\/uploads holds 1 PHP file: 2026\/11\/photo\.jpg\.php$/mu,
  );
  assert.match(content, /^- composer-audit: .*CVE-2026-59882/mu);
  assert.ok(!exec.calls.some(({ command }) => command.includes("sigillo") || command === "npx"));
  assert.match(stderr, /sent the failed security checks/u);
  assert.ok(!`${stdout}${stderr}`.includes(WEBHOOK));
});

test("under gq sigillo run, a webhook in the environment is ignored for GQ Platform ops'", async () => {
  const { code, stderr, exec, state } = await scheduled(
    { advisories: ADVISORY },
    {
      env: { ...WORKER_ENV, SIGILLO: "1" },
      files: {
        "package.json": `${JSON.stringify({ devDependencies: { sigillo: "0.13.0" } })}\n`,
        "node_modules/.bin/sigillo": "#!/bin/sh\n",
      },
    },
  );

  assert.equal(code, 1);
  // The stand-in Sigillo gives nothing, so nothing is sent.
  assert.deepEqual(state.alerts, []);
  assert.ok(exec.calls.some(({ args }) => args.includes("01M5Z0QYDH1PPN7N3C4A7KZAXJ")));
  assert.match(stderr, /the security alert wasn't sent/u);
});

test("an offboarded Site has nothing to check", async () => {
  const { code, stdout, fetch, exec } = await scheduled(
    {},
    {
      ops: { ...OPS, offboarded: { at: "2026-11-01T00:00:00.000Z", phase: "cut" } },
      argv: ["site", "check", "--security", "--alert"],
    },
  );

  assert.equal(code, 0);
  assert.match(stdout, /fixture is offboarded \(gq\.ops\.json offboarded\): nothing to check\./u);
  assert.deepEqual(fetch.requests, []);
  assert.deepEqual(exec.calls, []);
});

test("--security is production's CMS: --local and --url refuse it", async () => {
  for (const extra of [["--local"], ["--url", "https://x.example.test"]]) {
    const fixture = await createFixtureSite({ ops: OPS });
    const result = await fixture.run(["site", "check", "--security", ...extra]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /--security checks the production CMS/u);
  }
});

test("a script that reports nothing, or no Ploi token, fails as one integrity check", async () => {
  const silent = await scheduled({ integrity: null });
  assert.equal(silent.code, 1);
  assert.match(
    byName(silent.stdout)["cms-integrity"].detail,
    /reported nothing \(exit 0\): is PHP/u,
  );

  const env = { ...WORKER_ENV };
  delete env.PLOI_API_TOKEN;
  const blind = await scheduled({}, { env });
  assert.equal(blind.code, 1);
  assert.match(
    byName(blind.stdout)["cms-integrity"].detail,
    /can't be checked without PLOI_API_TOKEN/u,
  );
  assert.deepEqual(blind.state.scripts, []);
});

test("the Site's patched plugins are left out of the plugin checksums", async () => {
  const { state } = await scheduled(
    {},
    { files: { "apps/cms/patches/wpgraphql-blocks/2.2.0-quiet-unsafe-access.patch": "--- a\n" } },
  );

  assert.match(
    state.scripts[0].content,
    /wp plugin verify-checksums --all --format=csv --exclude='wpgraphql-blocks'/u,
  );
});

test("composer audit that can't run or doesn't report fails the check, saying why", async () => {
  const fixture = await createFixtureSite({ ops: OPS, files: CHECKOUT_FILES });
  for (const [respond, reason] of [
    [
      () => {
        throw Object.assign(new Error("spawn composer ENOENT"), { code: "ENOENT" });
      },
      /Composer isn't installed here/u,
    ],
    [
      () => ({
        code: 100,
        stderr:
          '\nThe "https://proxy.composer.getquick.io/packages.json" file could not be downloaded (HTTP/2 401)\n',
      }),
      /didn't report \(exit 100\): The "https:\/\/proxy\.composer\.getquick\.io\/packages\.json" file could not be downloaded \(HTTP\/2 401\)/u,
    ],
  ]) {
    const { fetch } = world();
    const exec = recordingExec(respond);
    const result = await fixture.run(["site", "check", "--security", "--json"], {
      env: WORKER_ENV,
      fetch,
      exec,
    });
    assert.equal(result.code, 1);
    assert.match(byName(result.stdout)["composer-audit"].detail, reason);
  }
});

test("composer audit's report is read in its own shapes", () => {
  assert.deepEqual(parseComposerAudit('{"advisories":[],"abandoned":[]}'), []);
  assert.deepEqual(
    parseComposerAudit(`Some notice\n${JSON.stringify({ advisories: ADVISORY })}`).map(
      ({ package: name, cve }) => [name, cve],
    ),
    [["guzzlehttp/psr7", "CVE-2026-59882"]],
  );
  // An older Composer keys a package's advisories by ID.
  assert.equal(
    parseComposerAudit(
      JSON.stringify({ advisories: { "a/b": { 0: { packageName: "a/b", title: "T" } } } }),
    )[0].title,
    "T",
  );
  assert.equal(parseComposerAudit("No packages - skipping audit."), null);
  assert.equal(parseComposerAudit('{"other":1}'), null);

  const many = Array.from({ length: 12 }, (_, index) => ({
    package: `v/p${index}`,
    title: `t${index}`,
    cve: null,
    severity: null,
  }));
  const check = auditCheck(many);
  assert.match(check.detail, /^composer audit finds 12 security advisories in 12 packages: /u);
  assert.match(check.detail, /; and 2 more$/u);
});

test("each Site gets its own daily slot between 03:00 and 04:59 UTC", () => {
  const slots = new Set();
  for (const project of ["larkspur", "bruaa", "ekis", "cooldowngaming", "shop"]) {
    const schedule = securityCheckSchedule(project);
    assert.equal(schedule, securityCheckSchedule(project), "stable");
    const [minute, hour, ...rest] = schedule.split(" ");
    assert.ok(Number(minute) >= 0 && Number(minute) < 60, schedule);
    assert.ok(["3", "4"].includes(hour), schedule);
    assert.deepEqual(rest, ["*", "*", "*"]);
    slots.add(schedule);
  }
  assert.ok(slots.size > 1);
  assert.equal(securityCheckSchedule("larkspur"), "14 4 * * *");
});

test("a stale backup alerts through the Worker's webhook; without the bound backups key it can't be listed", async () => {
  const stale = await scheduled({
    backups: backupObjects({ database: "fixture_db", ageHours: 50 }),
  });
  assert.equal(stale.code, 1);
  assert.equal(byName(stale.stdout)["db-backup"].status, "not-ready");
  assert.match(
    stale.state.alerts[0].body.content,
    /^- db-backup: the newest database backup .* is 2 days old/mu,
  );

  const env = { ...WORKER_ENV };
  delete env.BACKUPS_R2_ACCESS_KEY_ID;
  delete env.BACKUPS_R2_SECRET_ACCESS_KEY;
  const unbound = await scheduled({}, { env });
  assert.equal(unbound.code, 1);
  assert.match(
    byName(unbound.stdout)["db-backup"].detail,
    /can't be listed without BACKUPS_R2_ACCESS_KEY_ID/u,
  );
});
