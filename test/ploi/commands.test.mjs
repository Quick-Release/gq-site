// The Ploi workflows (`gq ploi provision`, `release`, `media`, `events` and `backups`) at the run()
// seam: a fixture site with content-site `ploi`, `releases`, `media` and
// `domains` blocks, an in-memory Ploi and R2 behind a recording fetch, and a
// recording exec standing in for git. Nothing here reaches the network.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import test from "node:test";
import { createFixtureSite, recordingExec, recordingFetch } from "../support/fixture-site.mjs";
import { otherSitesCrontabs, ploiPage } from "../support/ploi-pages.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const DEPLOY_SCRIPT = "#!/usr/bin/env bash\necho deploy v1.4.0\n";
const SERVER_IP = "203.0.113.7";

const OPS = Object.freeze({
  schemaVersion: 1,
  project: "fixture",
  variant: "content",
  domains: { admin: "admin.example.test", frontend: "www.example.test" },
  ploi: {
    serverId: "12",
    siteId: "34",
    systemUser: "fixture",
    projectRoot: "/",
    webDirectory: "/apps/cms/web",
    database: "fixture_staging",
    envTemplate: "apps/cms/.env.production.example",
    deployScript: "deploy/ploi/admin.sh",
  },
  releases: { bucket: "fixture-releases", prefix: "admin/" },
  media: { bucket: "fixture-media", domain: "media.example.test" },
  cloudflare: { accountId: "account-1", zoneId: "zone-1", zoneName: "example.test" },
});

const ENV_TEMPLATE = [
  "DB_NAME='site'",
  "DB_USER='site_user'",
  "DB_PASSWORD='replace-with-a-strong-password'",
  "WP_HOME='https://admin.example.test'",
  "AUTH_KEY='replace-me'",
].join("\n");
const READY_ENV = [
  "DB_NAME='fixture_staging'",
  "DB_USER='fixture_staging'",
  "DB_PASSWORD='kept'",
  "WP_HOME='https://admin.example.test'",
  "AUTH_KEY='kept-salt'",
  "",
].join("\n");

const RELEASE_ENV = Object.freeze({
  PLOI_API_TOKEN: "ploi-secret",
  COMPOSER_AUTH: '{"http-basic":{}}',
  R2_ACCESS_KEY_ID: "r2-key",
  R2_SECRET_ACCESS_KEY: "r2-secret",
});

function site({ ops = OPS, files = {} } = {}) {
  return createFixtureSite({
    ops,
    files: {
      "deploy/ploi/admin.sh": DEPLOY_SCRIPT,
      "apps/cms/.env.production.example": ENV_TEMPLATE,
      ...files,
    },
  });
}

// An in-memory Ploi server 12 / site 34 behind a recording fetch. `state`
// holds what Ploi would report; `deployResult` is the line the deploy script
// prints; R2 answers HEAD (missing unless `archived`) and PUT.
function fakeProviders({
  state: overrides = {},
  deployResult = `FIXTURE_DEPLOY_STATUS=success SHA=${SHA}`,
  archived = false,
  // How GET .env answers: Ploi documents `content`; the live API has
  // answered `data`.
  envField = "data",
} = {}) {
  const site = {
    id: 34,
    domain: OPS.domains.admin,
    status: "active",
    system_user: "fixture",
    web_directory: "/apps/cms/web",
    project_root: "/",
  };
  const state = {
    site,
    deployScript: DEPLOY_SCRIPT,
    env: READY_ENV,
    repository: { provider: "none" },
    logs: [{ id: 3, type: "deploy" }],
    crontabs: [],
    ...overrides,
  };
  const fetch = recordingFetch(({ method, url, body }) => {
    const { hostname, pathname, search } = new URL(url);
    if (hostname.endsWith(".r2.cloudflarestorage.com")) {
      if (method === "HEAD") return new Response(null, { status: archived ? 200 : 404 });
      if (method === "PUT") {
        state.uploaded = [...(state.uploaded ?? []), new URL(url).pathname];
        return new Response(null, { status: 200 });
      }
      // A listing: the backups bucket's upload key may only write.
      if (method === "GET") return new Response(null, { status: state.uploadKeyLists ? 200 : 403 });
    }
    const path = `${pathname.replace("/api/servers/12", "")}${search}`;
    const route = `${method} ${path}`;
    const data = body === undefined ? undefined : JSON.parse(body);
    if (method === "GET" && pathname === "/api/servers/12/crontabs") {
      return ploiPage(url, state.crontabs);
    }
    switch (route) {
      case "GET ":
        return { data: { ip_address: SERVER_IP } };
      case "GET /system-users?per_page=100":
        return { data: [{ name: "fixture" }] };
      case "GET /sites?per_page=100":
        return { data: state.site ? [state.site] : [] };
      case "GET /databases?per_page=100":
        return { data: [{ id: 5, name: "fixture_staging" }] };
      case "GET /sites/34":
        return { data: state.site };
      case "GET /sites/34/repository":
        return { data: { repository: state.repository } };
      case "GET /sites/34/env":
        return { [envField]: state.env };
      case "PATCH /sites/34/env":
        state.env = data.content;
        return {};
      case "GET /sites/34/certificates?per_page=100":
        return { data: [{ type: "letsencrypt", status: "active" }] };
      case "GET /sites/34/deploy/script":
        return { deploy_script: state.deployScript };
      case "PATCH /sites/34/deploy/script":
        state.deployScript = data.deploy_script;
        return {};
      case "GET /sites/34/log?per_page=5":
        return { data: state.logs };
      case "POST /sites/34/deploy":
        state.deployed = data.variables;
        state.logs = [{ id: 4, type: "deploy" }, ...state.logs];
        return {};
      case "POST /crontabs":
        state.crontabs = [...state.crontabs, { id: state.crontabs.length + 1, ...data }];
        return { data: state.crontabs.at(-1) };
      case "GET /sites/34/log/4":
        return { data: { content: `composer install\n${deployResult}\n` } };
      default:
        throw new Error(`Unexpected request: ${route}`);
    }
  });
  return { fetch, state };
}

// git for the release commit: no v* tag at HEAD, VERSION 1.4.0, and an
// archive written to wherever --output points.
function fakeGit({ tag = null } = {}) {
  return recordingExec(async ({ command, args }) => {
    assert.equal(command, "git");
    if (args[0] === "describe") {
      return tag ? { stdout: `${tag}\n` } : { code: 128, stderr: "fatal: no tag exactly matches" };
    }
    if (args[0] === "rev-parse") return { stdout: `${SHA}\n` };
    if (args[0] === "show" && args[1] === `${SHA}:VERSION`) return { stdout: "1.4.0\n" };
    if (args[0] === "show" && args[1] === `${SHA}:deploy/ploi/admin.sh`) {
      return { stdout: DEPLOY_SCRIPT };
    }
    if (args[0] === "archive") {
      const output = args.find((argument) => argument.startsWith("--output=")).slice(9);
      await writeFile(output, "release-archive");
      return {};
    }
    return { code: 1, stderr: `unexpected git ${args.join(" ")}` };
  });
}

const resolvesToServer = async () => [{ address: SERVER_IP }];
const requestLine = ({ method, url }) => `${method} ${new URL(url).pathname}`;

// --- gq ploi release -------------------------------------------------------

test("ploi release syncs the stored deploy script from the release commit, then deploys", async () => {
  const fixture = await site();
  const { fetch, state } = fakeProviders({ state: { deployScript: "echo stale\n" } });
  const exec = fakeGit();

  const result = await fixture.run(["ploi", "release"], { env: RELEASE_ENV, fetch, exec });

  assert.equal(result.code, 0, result.stderr);
  const lines = fetch.requests.map(requestLine);
  const synced = lines.indexOf("PATCH /api/servers/12/sites/34/deploy/script");
  const deployed = lines.indexOf("POST /api/servers/12/sites/34/deploy");
  assert.ok(synced !== -1 && deployed !== -1, lines.join("\n"));
  assert.ok(synced < deployed, "the deploy script is synced before the deploy starts");
  assert.equal(state.deployScript, DEPLOY_SCRIPT);
  // The script comes from the release commit, not the working tree.
  assert.ok(exec.calls.some(({ args }) => args.join(" ") === `show ${SHA}:deploy/ploi/admin.sh`));
  assert.match(result.stdout, /Updated the Ploi deploy script from deploy\/ploi\/admin\.sh\./u);
  assert.match(result.stdout, /Deployed v1\.4\.0 \(0123456\)/u);
  assert.match(result.stdout, /https:\/\/admin\.example\.test\n$/u);
});

test("ploi release hands COMPOSER_AUTH and the presigned archive over as deploy variables", async () => {
  const fixture = await site();
  const { fetch, state } = fakeProviders();
  const exec = fakeGit();

  const result = await fixture.run(["ploi", "release"], { env: RELEASE_ENV, fetch, exec });

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(Object.keys(state.deployed).sort(), ["archive_url", "composer_auth"]);
  assert.equal(state.deployed.composer_auth, RELEASE_ENV.COMPOSER_AUTH);
  const archiveUrl = new URL(state.deployed.archive_url);
  assert.equal(
    `${archiveUrl.origin}${archiveUrl.pathname}`,
    "https://account-1.r2.cloudflarestorage.com/fixture-releases/admin/v1.4.0-0123456789ab.tar.gz",
  );
  assert.equal(archiveUrl.searchParams.get("X-Amz-Expires"), "1800");
  // The login never reaches a child process's arguments or the output.
  assert.ok(!JSON.stringify(exec.calls).includes(RELEASE_ENV.COMPOSER_AUTH));
  assert.ok(!result.stdout.includes(RELEASE_ENV.COMPOSER_AUTH));
});

test("ploi release fails without COMPOSER_AUTH before uploading or deploying", async () => {
  const fixture = await site();
  const { fetch } = fakeProviders();
  const { COMPOSER_AUTH, ...env } = RELEASE_ENV;
  void COMPOSER_AUTH;

  const result = await fixture.run(["ploi", "release"], { env, fetch, exec: fakeGit() });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /^gq: COMPOSER_AUTH is missing/u);
  assert.deepEqual(fetch.requests, []);
});

test("ploi release refuses a COMPOSER_AUTH without the Site's declared Composer login", async () => {
  const composer = {
    logins: {
      "composer.gravity.io": {
        usernameSecret: "GRAVITY_FORMS_LICENSE_KEY",
        password: "https://admin.example.test",
      },
    },
  };
  const fixture = await site({ ops: { ...OPS, composer } });
  const { fetch } = fakeProviders();

  const result = await fixture.run(["ploi", "release"], {
    env: { ...RELEASE_ENV, COMPOSER_AUTH: '{"http-basic":{}}' },
    fetch,
    exec: fakeGit(),
  });

  assert.equal(result.code, 1);
  assert.match(
    result.stderr,
    /^gq: COMPOSER_AUTH has no login for composer\.gravity\.io, which gq\.ops\.json composer\.logins declares: the Ploi release needs GRAVITY_FORMS_LICENSE_KEY .* In CI the Worker has COMPOSER_AUTH from gq ci deploy: run it again\.\n$/u,
  );
  assert.deepEqual(fetch.requests, []);
});

test("ploi release packs the shipped paths of the release commit with a RELEASE manifest", async () => {
  const fixture = await site();
  const { fetch } = fakeProviders();
  const exec = fakeGit({ tag: "v1.4.0" });

  const result = await fixture.run(["ploi", "release"], { env: RELEASE_ENV, fetch, exec });

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(
    exec.calls.map(({ args }) => args[0]),
    ["describe", "rev-parse", "show", "show", "archive"],
  );
  assert.deepEqual(exec.calls[1].args, ["rev-parse", "v1.4.0^{commit}"]);
  const archive = exec.calls[4].args;
  assert.ok(
    archive.includes(`--add-virtual-file=RELEASE:version=1.4.0\ncommit=${SHA}\nref=v1.4.0\n`),
  );
  assert.deepEqual(archive.slice(-4), [SHA, "--", "apps/cms", "deploy/ploi"]);
  assert.ok(exec.calls.every(({ cwd }) => cwd === fixture.root));
  const put = fetch.requests.find(({ method }) => method === "PUT");
  assert.equal(Buffer.from(put.body).toString(), "release-archive");
  assert.match(put.headers.authorization, /^AWS4-HMAC-SHA256 Credential=r2-key\//u);
});

test("ploi release reuses an archive already in R2 and reads --ref and --git-dir", async () => {
  const fixture = await site();
  const { fetch } = fakeProviders({ archived: true });
  const exec = fakeGit();

  const result = await fixture.run(["ploi", "release", "--ref", "v1.4.0", "--git-dir", "source"], {
    env: {
      ...RELEASE_ENV,
      RELEASES_R2_ACCESS_KEY_ID: "ci-key",
      RELEASES_R2_SECRET_ACCESS_KEY: "s",
    },
    fetch,
    exec,
  });

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(
    exec.calls.map(({ args }) => args[0]),
    ["rev-parse", "show", "show"],
  );
  assert.ok(exec.calls.every(({ cwd }) => cwd === fixture.path("source")));
  assert.ok(!fetch.requests.some(({ method }) => method === "PUT"));
  // CI passes the releases key as RELEASES_R2_*, beside its own R2_*.
  const head = fetch.requests.find(({ method }) => method === "HEAD");
  assert.match(head.headers.authorization, /Credential=ci-key\//u);
});

test("ploi release leaves a matching deploy script alone", async () => {
  const fixture = await site();
  const { fetch } = fakeProviders();

  const result = await fixture.run(["ploi", "release"], {
    env: RELEASE_ENV,
    fetch,
    exec: fakeGit(),
  });

  assert.equal(result.code, 0, result.stderr);
  assert.ok(
    !fetch.requests.some(({ method, url }) => method === "PATCH" && url.endsWith("/deploy/script")),
  );
  assert.doesNotMatch(result.stdout, /Updated the Ploi deploy script/u);
});

test("ploi release fails when Ploi deploys another commit or reports a failure", async () => {
  const fixture = await site();

  const otherCommit = await fixture.run(["ploi", "release"], {
    env: RELEASE_ENV,
    fetch: fakeProviders({ deployResult: "FIXTURE_DEPLOY_STATUS=success SHA=fedcba" }).fetch,
    exec: fakeGit(),
  });
  assert.equal(otherCommit.code, 1);
  assert.match(otherCommit.stderr, new RegExp(`Ploi deployed fedcba, expected ${SHA}`, "u"));
  assert.match(otherCommit.stdout, /Release not deployed\./u);

  const failed = await fixture.run(["ploi", "release"], {
    env: RELEASE_ENV,
    fetch: fakeProviders({ deployResult: "FIXTURE_DEPLOY_STATUS=failed" }).fetch,
    exec: fakeGit(),
  });
  assert.equal(failed.code, 1);
  assert.match(failed.stderr, /Deploy failed/u);
});

test("ploi release names the gq.ops.json key a site lacks", async () => {
  const { releases, ...ops } = OPS;
  void releases;
  const fixture = await site({ ops });

  const result = await fixture.run(["ploi", "release"], { env: RELEASE_ENV });

  assert.equal(result.code, 1);
  assert.equal(result.stderr, "gq: gq.ops.json releases.bucket is required.\n");
});

// --- gq release package (a package redeploy through ploi release) ---------

const DEV_COMMIT = "b18a61aa565ac77618c772f1e50f4c42155cafa7";

function lockWith(version, reference) {
  return `${JSON.stringify(
    {
      packages: [{ name: "getquick/gq-design", version, source: { type: "git", reference } }],
      "packages-dev": [],
    },
    null,
    4,
  )}\n`;
}

// A content site at 1.4.0 whose CMS requires gq-design from main, locked at
// 0.4.6.
function packageSite() {
  const json = (data) => `${JSON.stringify(data, null, 2)}\n`;
  return site({
    files: {
      VERSION: "1.4.0\n",
      "package.json": json({ name: "fixture", version: "1.4.0", private: true }),
      "apps/frontend/package.json": json({ name: "frontend", version: "1.4.0" }),
      "apps/cms/composer.json": json({
        require: { "getquick/gq-design": "dev-main as 0.5.99" },
      }),
      "apps/cms/composer.lock": lockWith("0.4.6", "a".repeat(40)),
    },
  });
}

// Composer (whose update writes `lock`, if any) and git: a clean tree until
// Composer has run, then the release commit the fake git of ploi release reads.
function packageExec(fixture, { lock } = {}) {
  const release = fakeGit();
  let updated = false;
  return recordingExec(async (call) => {
    const { command, args } = call;
    if (command === "sh") return {};
    if (command === "composer") {
      if (args[0] === "update") {
        if (lock) await writeFile(fixture.path("apps/cms/composer.lock"), lock);
        updated = Boolean(lock);
      }
      return {};
    }
    if (command === "git" && args[0] === "status") {
      return { stdout: updated ? " M apps/cms/composer.lock\n" : "" };
    }
    if (command === "git" && (args[0] === "add" || args[0] === "commit")) return {};
    return release(command, args);
  });
}

test("release package updates one package, commits composer.lock and deploys that commit", async () => {
  const fixture = await packageSite();
  const { fetch, state } = fakeProviders();
  const exec = packageExec(fixture, { lock: lockWith("dev-main", DEV_COMMIT) });

  const result = await fixture.run(["release", "package", "getquick/gq-design"], {
    env: RELEASE_ENV,
    fetch,
    exec,
  });

  assert.equal(result.code, 0, result.stderr);
  const commands = exec.calls.map(({ command, args }) => [command, ...args].join(" "));
  const update = commands.indexOf(
    "composer update getquick/gq-design --with-dependencies --no-interaction",
  );
  const commit = commands.indexOf(
    "git commit -m Update getquick/gq-design to dev-main (b18a61aa565a)",
  );
  const released = commands.indexOf("git rev-parse HEAD^{commit}");
  assert.ok(update !== -1 && commit !== -1 && released !== -1, commands.join("\n"));
  assert.ok(update < commands.indexOf("git add --update"));
  assert.ok(commands.indexOf("git add --update") < commit);
  assert.ok(commit < released, "the release is of the new commit");
  // Composer runs in the CMS with the registry login.
  const composer = exec.calls[update];
  assert.equal(composer.cwd, fixture.path("apps/cms"));
  assert.equal(composer.env.COMPOSER_AUTH, RELEASE_ENV.COMPOSER_AUTH);
  assert.ok(!commands.some((line) => line.startsWith("git tag") || line.startsWith("git push")));
  assert.ok(state.deployed, "Ploi deployed");
  assert.match(result.stdout, /Deployed v1\.4\.0 \(0123456\)/u);
  assert.match(result.stdout, /Push the commit/u);
});

test("release package with nothing to update redeploys HEAD without committing", async () => {
  const fixture = await packageSite();
  const { fetch, state } = fakeProviders();
  const exec = packageExec(fixture);

  const result = await fixture.run(["release", "package", "getquick/gq-design"], {
    env: RELEASE_ENV,
    fetch,
    exec,
  });

  assert.equal(result.code, 0, result.stderr);
  const commands = exec.calls.map(({ command, args }) => [command, ...args].join(" "));
  assert.ok(!commands.some((line) => line.startsWith("git commit")), commands.join("\n"));
  assert.match(result.stdout, /already pins getquick\/gq-design 0\.4\.6; deploying HEAD/u);
  assert.ok(state.deployed);
});

test("release package refuses a dirty tree, an unrequired package and a malformed name", async () => {
  const fixture = await packageSite();
  const dirty = recordingExec(({ command, args }) =>
    command === "git" && args[0] === "status" ? { stdout: " M README.md\n" } : {},
  );

  const unclean = await fixture.run(["release", "package", "getquick/gq-design"], {
    env: RELEASE_ENV,
    exec: dirty,
  });
  assert.equal(unclean.code, 1);
  assert.match(unclean.stderr, /requires a clean working tree/u);
  assert.ok(!dirty.calls.some(({ command }) => command === "composer"));

  const unrequired = await fixture.run(["release", "package", "getquick/gq-support"], {
    env: RELEASE_ENV,
  });
  assert.equal(unrequired.code, 1);
  assert.equal(
    unrequired.stderr,
    "gq: apps/cms/composer.json doesn't require getquick/gq-support.\n",
  );

  const malformed = await fixture.run(["release", "package", "gq-design"], { env: RELEASE_ENV });
  assert.equal(malformed.code, 1);
  assert.equal(malformed.stderr, "gq: Usage: gq release package <composer-package>\n");
});

// --- gq ploi provision -----------------------------------------------------

// The crontab that runs WordPress's due scheduled events (ADR 0022).
const WP_CRON_CRONTAB = {
  user: "fixture",
  frequency: "* * * * *",
  command:
    'cd /home/fixture/admin.example.test/apps/cms && PATH="/usr/local/bin:$PATH" flock -n /home/fixture/.gq-wp-cron-admin.example.test.lock wp cron event run --due-now --quiet',
};
const PROVISIONED_CRONTABS = [{ id: 1, ...WP_CRON_CRONTAB }];

test("ploi provision --dry-run reports a provisioned site and changes nothing", async () => {
  const fixture = await site();
  const { fetch } = fakeProviders({ state: { crontabs: PROVISIONED_CRONTABS } });

  const result = await fixture.run(["ploi", "provision", "--dry-run"], {
    env: RELEASE_ENV,
    fetch,
    lookup: resolvesToServer,
  });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(
    result.stdout,
    [
      "Ploi provision · admin.example.test",
      "Inspecting Ploi",
      "Inspected Ploi",
      "Plan:",
      "  ✓ system user fixture",
      "  ✓ site admin.example.test (34)",
      "  ✓ custom deployments (no git; releases come from R2)",
      "  ✓ database fixture_staging and site .env",
      "  ✓ deploy script matches deploy/ploi/admin.sh",
      `  ✓ WP-Cron crontab (fixture, every minute): ${WP_CRON_CRONTAB.command}`,
      "  ✓ SSL certificate (active)",
      "Dry run: nothing to change.",
      "",
    ].join("\n"),
  );
  assert.ok(fetch.requests.every(({ method }) => method === "GET"));
});

test("ploi provision --dry-run reports drift without writing", async () => {
  const fixture = await site();
  const { fetch } = fakeProviders({
    state: {
      crontabs: PROVISIONED_CRONTABS,
      deployScript: "echo stale\n",
      repository: { provider: "github", user: "Quick-Release", name: "fixture" },
    },
  });

  const result = await fixture.run(["ploi", "provision", "--dry-run"], {
    env: RELEASE_ENV,
    fetch,
    lookup: resolvesToServer,
  });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /~ switch from git \(Quick-Release\/fixture\)/u);
  assert.match(result.stdout, /~ deploy script ← deploy\/ploi\/admin\.sh/u);
  assert.match(result.stdout, /Dry run: 2 change\(s\) pending\./u);
  assert.ok(fetch.requests.every(({ method }) => method === "GET"));
});

test("ploi provision refuses to apply without a terminal or --yes", async () => {
  const fixture = await site();
  const { fetch } = fakeProviders({
    state: { deployScript: "echo stale\n", crontabs: PROVISIONED_CRONTABS },
  });

  const result = await fixture.run(["ploi", "provision"], {
    env: RELEASE_ENV,
    fetch,
    lookup: resolvesToServer,
  });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /Not a TTY: re-run with --yes to apply, or --dry-run to inspect\./u);
  assert.ok(fetch.requests.every(({ method }) => method === "GET"));
});

test("ploi provision --yes applies the plan and records the site ID in gq.ops.json", async () => {
  const fixture = await site({ ops: { ...OPS, ploi: { ...OPS.ploi, siteId: "" } } });
  const { fetch, state } = fakeProviders({
    state: { deployScript: "echo stale\n", crontabs: PROVISIONED_CRONTABS },
  });

  const result = await fixture.run(["ploi", "provision", "--yes"], {
    env: RELEASE_ENV,
    fetch,
    lookup: resolvesToServer,
  });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(state.deployScript, DEPLOY_SCRIPT);
  const ops = JSON.parse(await readFile(fixture.path("gq.ops.json"), "utf8"));
  assert.equal(ops.ploi.siteId, "34");
  assert.match(result.stdout, /Deploy with: gq ploi release\n$/u);
});

test("ploi provision records the site ID when gq.ops.json has no ploi.siteId yet", async () => {
  const ploi = { ...OPS.ploi };
  delete ploi.siteId;
  const fixture = await site({ ops: { ...OPS, ploi } });
  const { fetch } = fakeProviders({ state: { crontabs: PROVISIONED_CRONTABS } });

  const result = await fixture.run(["ploi", "provision", "--yes"], {
    env: RELEASE_ENV,
    fetch,
    lookup: resolvesToServer,
  });

  assert.equal(result.code, 0, result.stderr);
  const ops = JSON.parse(await readFile(fixture.path("gq.ops.json"), "utf8"));
  assert.deepEqual(ops, OPS);
});

test("ploi provision records the site ID in the gq.ops.json --config selects", async () => {
  const unset = { ...OPS, ploi: { ...OPS.ploi, siteId: "" } };
  const fixture = await site({
    files: { "alternate.ops.json": `${JSON.stringify(unset, null, 2)}\n` },
  });
  const { fetch } = fakeProviders({ state: { crontabs: PROVISIONED_CRONTABS } });

  const result = await fixture.run(
    ["ploi", "provision", "--yes", "--config", "alternate.ops.json"],
    {
      env: RELEASE_ENV,
      fetch,
      lookup: resolvesToServer,
    },
  );

  assert.equal(result.code, 0, result.stderr);
  const alternate = JSON.parse(await readFile(fixture.path("alternate.ops.json"), "utf8"));
  assert.equal(alternate.ploi.siteId, "34");
  const root = JSON.parse(await readFile(fixture.path("gq.ops.json"), "utf8"));
  assert.deepEqual(root, OPS);
});

test("ploi provision warns about SSL when the domain doesn't resolve to the server", async () => {
  const fixture = await site();
  const { fetch } = fakeProviders({ state: { crontabs: PROVISIONED_CRONTABS } });
  const fetchWithoutCertificate = recordingFetch(async (request) =>
    request.url.endsWith("/certificates?per_page=100")
      ? { data: [] }
      : fetch(request.url, { method: request.method, body: request.body }),
  );

  // run() without a lookup: DNS is unavailable, as for a domain that doesn't resolve.
  const result = await fixture.run(["ploi", "provision", "--dry-run"], {
    env: RELEASE_ENV,
    fetch: fetchWithoutCertificate,
  });

  assert.equal(result.code, 0, result.stderr);
  assert.match(
    result.stdout,
    /! no SSL yet: admin\.example\.test does not resolve to 203\.0\.113\.7/u,
  );
});

test("ploi provision adds the crontab that runs WordPress's due scheduled events, once", async () => {
  const fixture = await site();
  const { fetch, state } = fakeProviders();

  const dryRun = await fixture.run(["ploi", "provision", "--dry-run"], {
    env: RELEASE_ENV,
    fetch,
    lookup: resolvesToServer,
  });
  assert.equal(dryRun.code, 0, dryRun.stderr);
  assert.ok(
    dryRun.stdout.includes(`+ WP-Cron crontab (fixture, every minute): ${WP_CRON_CRONTAB.command}`),
    dryRun.stdout,
  );
  assert.deepEqual(state.crontabs, []);

  const result = await fixture.run(["ploi", "provision", "--yes"], {
    env: RELEASE_ENV,
    fetch,
    lookup: resolvesToServer,
  });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(
    state.crontabs.map(({ user, frequency, command }) => ({ user, frequency, command })),
    [WP_CRON_CRONTAB],
  );

  // A Site that already has it, beside the delivery retry crontab, plans nothing.
  state.crontabs = [{ id: 7, ...RETRY_CRONTAB }, ...state.crontabs];
  const again = await fixture.run(["ploi", "provision", "--yes"], {
    env: RELEASE_ENV,
    fetch,
    lookup: resolvesToServer,
  });
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stdout, /Everything is already provisioned\./u);
  assert.equal(fetch.requests.filter(({ method }) => method === "POST").length, 1);
});

test("ploi provision keeps a WP-Cron crontab that runs less often, and warns", async () => {
  const fixture = await site();
  const { fetch, state } = fakeProviders({
    state: { crontabs: [{ id: 4, ...WP_CRON_CRONTAB, frequency: "*/5 * * * *" }] },
  });

  const result = await fixture.run(["ploi", "provision", "--yes"], {
    env: RELEASE_ENV,
    fetch,
    lookup: resolvesToServer,
  });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /the WP-Cron crontab runs at "\*\/5 \* \* \* \*", not every minute/u);
  assert.equal(state.crontabs.length, 1);
  assert.ok(!fetch.requests.some(({ method }) => method === "POST"));
});

// --- gq ploi media ---------------------------------------------------------

const MEDIA_ENV = Object.freeze({
  PLOI_API_TOKEN: "ploi-secret",
  S3_UPLOADS_KEY: "media-key",
  S3_UPLOADS_SECRET: "media-secret",
});

test("ploi media sets only the S3 Uploads lines of the Ploi site's .env", async () => {
  const fixture = await site();
  const { fetch, state } = fakeProviders();

  const result = await fixture.run(["ploi", "media"], { env: MEDIA_ENV, fetch });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(
    state.env,
    READY_ENV +
      [
        "S3_UPLOADS_BUCKET='fixture-media'",
        "S3_UPLOADS_KEY='media-key'",
        "S3_UPLOADS_SECRET='media-secret'",
        "S3_UPLOADS_ENDPOINT='https://account-1.r2.cloudflarestorage.com'",
        "S3_UPLOADS_BUCKET_URL='https://media.example.test'",
        "",
      ].join("\n"),
  );
  // The plan names the lines, never their values.
  assert.match(result.stdout, /~ S3_UPLOADS_SECRET/u);
  assert.ok(!result.stdout.includes("media-secret"));

  const again = await fixture.run(["ploi", "media"], { env: MEDIA_ENV, fetch });
  assert.match(again.stdout, /already has the S3 Uploads settings/u);
  assert.equal(fetch.requests.filter(({ method }) => method === "PATCH").length, 1);
});

test("ploi media --dry-run changes nothing, and needs the bucket's credentials", async () => {
  const fixture = await site();
  const { fetch, state } = fakeProviders();

  const dryRun = await fixture.run(["ploi", "media", "--dry-run"], { env: MEDIA_ENV, fetch });
  assert.equal(dryRun.code, 0, dryRun.stderr);
  assert.match(dryRun.stdout, /Dry run: nothing changed\./u);
  assert.equal(state.env, READY_ENV);

  const missing = await fixture.run(["ploi", "media"], {
    env: { PLOI_API_TOKEN: "ploi-secret" },
    fetch,
  });
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /S3_UPLOADS_KEY \/ S3_UPLOADS_SECRET are missing/u);
});

// --- gq ploi fonts ---------------------------------------------------------

const FONTS_OPS = Object.freeze({
  ...OPS,
  sigillo: {
    apiUrl: "https://secrets.example.test",
    projectId: "SITE123",
    environments: { staging: "stage" },
  },
});
const SIGILLO_BIN = "node_modules/.bin/sigillo";
const FONTS_KEY_VALUE = "AIza-fleet-google-fonts-key";

function fontsSite() {
  return site({
    ops: FONTS_OPS,
    files: {
      "package.json": `${JSON.stringify({ devDependencies: { sigillo: "0.13.0" } })}\n`,
      [SIGILLO_BIN]: "#!/bin/sh\n",
    },
  });
}

// Sigillo GETQUICK Registry prod, holding the fleet's key unless `stored` is
// false; any other project or environment is refused.
function fakeRegistry({ stored = true } = {}) {
  return recordingExec(({ command, args, input }) => {
    assert.ok(command.endsWith(SIGILLO_BIN), `unexpected child: ${command}`);
    assert.equal(input, undefined);
    const flag = (name) => args[args.indexOf(name) + 1];
    assert.equal(flag("--api-url"), "https://secrets.example.test");
    if (flag("--project") !== "01M3AZV1P6VE2QV0Q8QPS3YPHN" || flag("--env") !== "prod") {
      return { code: 1, stderr: "forbidden" };
    }
    if (args[0] === "secrets" && args[1] === "get" && args[2] === "GETQUICK_GOOGLE_FONTS_API_KEY") {
      return stored ? { stdout: `${FONTS_KEY_VALUE}\n` } : { code: 1, stderr: "not found" };
    }
    return { code: 1, stderr: `unexpected sigillo ${args.join(" ")}` };
  });
}

test("ploi fonts sets only the Google Fonts key line, read from GETQUICK Registry, never showing it", async () => {
  const fixture = await fontsSite();
  const { fetch, state } = fakeProviders();
  const exec = fakeRegistry();

  const result = await fixture.run(["ploi", "fonts"], {
    env: { PLOI_API_TOKEN: "ploi-secret" },
    fetch,
    exec,
  });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(state.env, `${READY_ENV}GETQUICK_GOOGLE_FONTS_API_KEY='${FONTS_KEY_VALUE}'\n`);
  assert.match(result.stdout, /~ GETQUICK_GOOGLE_FONTS_API_KEY/u);
  // Never in argv, output or errors.
  for (const { args } of exec.calls) assert.ok(!args.includes(FONTS_KEY_VALUE));
  assert.ok(!result.stdout.includes(FONTS_KEY_VALUE) && !result.stderr.includes(FONTS_KEY_VALUE));

  const again = await fixture.run(["ploi", "fonts"], {
    env: { PLOI_API_TOKEN: "ploi-secret" },
    fetch,
    exec,
  });
  assert.match(again.stdout, /already has GETQUICK_GOOGLE_FONTS_API_KEY/u);
  assert.equal(fetch.requests.filter(({ method }) => method === "PATCH").length, 1);
});

test("ploi fonts --dry-run changes nothing; a key in the environment wins; a missing one is named", async () => {
  const fixture = await fontsSite();
  const { fetch, state } = fakeProviders();

  const dryRun = await fixture.run(["ploi", "fonts", "--dry-run"], {
    env: { PLOI_API_TOKEN: "ploi-secret" },
    fetch,
    exec: fakeRegistry(),
  });
  assert.equal(dryRun.code, 0, dryRun.stderr);
  assert.match(dryRun.stdout, /Dry run: nothing changed\./u);
  assert.equal(state.env, READY_ENV);

  const given = await fixture.run(["ploi", "fonts"], {
    env: { PLOI_API_TOKEN: "ploi-secret", GETQUICK_GOOGLE_FONTS_API_KEY: "rotated-key" },
    fetch,
    exec: fakeRegistry({ stored: false }),
  });
  assert.equal(given.code, 0, given.stderr);
  assert.match(state.env, /^GETQUICK_GOOGLE_FONTS_API_KEY='rotated-key'$/mu);

  const missing = await fixture.run(["ploi", "fonts"], {
    env: { PLOI_API_TOKEN: "ploi-secret" },
    fetch,
    exec: fakeRegistry({ stored: false }),
  });
  assert.equal(missing.code, 1);
  assert.match(
    missing.stderr,
    /GETQUICK_GOOGLE_FONTS_API_KEY couldn't be read from Sigillo GETQUICK Registry prod \(project 01M3AZV1P6VE2QV0Q8QPS3YPHN\)/u,
  );
  assert.doesNotMatch(missing.stderr, /not found/u, "Sigillo's own stderr isn't repeated");
});

// --- gq ploi events --------------------------------------------------------

const EVENT_KEY = "fixture-event-signing-key-0123456789abcdef";
const RETRY_CRONTAB = {
  user: "fixture",
  frequency: "* * * * *",
  command:
    'cd /home/fixture/admin.example.test/apps/cms && PATH="/usr/local/bin:$PATH" wp gq-events retry-due --quiet',
};

test("ploi events sets only the CMS's event secret in the Ploi site's .env, never showing it", async () => {
  const fixture = await site();
  const { fetch, state } = fakeProviders();
  const env = { PLOI_API_TOKEN: "ploi-secret", PUBLICATION_EVENT_SECRET: EVENT_KEY };

  const result = await fixture.run(["ploi", "events"], { env, fetch });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(state.env, `${READY_ENV}PUBLICATION_EVENT_SECRET='${EVENT_KEY}'\n`);
  assert.match(result.stdout, /~ PUBLICATION_EVENT_SECRET/u);
  assert.ok(!result.stdout.includes(EVENT_KEY));

  const again = await fixture.run(["ploi", "events"], { env, fetch });
  assert.match(again.stdout, /already has this Site's PUBLICATION_EVENT_SECRET/u);
  assert.equal(fetch.requests.filter(({ method }) => method === "PATCH").length, 1);
});

const CONSENT_TOKEN = "fixture-consent-read-token-0123456789abcdef";

test("ploi events mirrors the consent read token to the CMS, with the Frontend URL it may be sent to", async () => {
  const fixture = await site();
  const { fetch, state } = fakeProviders();
  const env = {
    PLOI_API_TOKEN: "ploi-secret",
    PUBLICATION_EVENT_SECRET: EVENT_KEY,
    CONSENT_READ_TOKEN: CONSENT_TOKEN,
  };

  const result = await fixture.run(["ploi", "events"], { env, fetch });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(
    state.env,
    `${READY_ENV}PUBLICATION_EVENT_SECRET='${EVENT_KEY}'\n` +
      `GETQUICK_CONSENT_READ_TOKEN='${CONSENT_TOKEN}'\n` +
      "GETQUICK_FRONTEND_URL='https://www.example.test'\n",
  );
  assert.match(result.stdout, /~ GETQUICK_CONSENT_READ_TOKEN/u);
  assert.ok(!result.stdout.includes(CONSENT_TOKEN));

  const again = await fixture.run(["ploi", "events"], { env, fetch });
  assert.match(
    again.stdout,
    /already has this Site's PUBLICATION_EVENT_SECRET, GETQUICK_CONSENT_READ_TOKEN/u,
  );
  assert.equal(fetch.requests.filter(({ method }) => method === "PATCH").length, 1);
});

test("ploi events refuses a consent read token too short for the Frontend", async () => {
  const fixture = await site();
  const { fetch, state } = fakeProviders();

  const result = await fixture.run(["ploi", "events"], {
    env: {
      PLOI_API_TOKEN: "ploi-secret",
      PUBLICATION_EVENT_SECRET: EVENT_KEY,
      CONSENT_READ_TOKEN: "short",
    },
    fetch,
  });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /CONSENT_READ_TOKEN must be at least 32 characters/u);
  assert.equal(state.env, READY_ENV);
});

test("ploi events adds the crontab that retries the CMS's undelivered events every minute, once", async () => {
  const fixture = await site();
  const { fetch, state } = fakeProviders();
  const env = { PLOI_API_TOKEN: "ploi-secret", PUBLICATION_EVENT_SECRET: EVENT_KEY };

  const result = await fixture.run(["ploi", "events"], { env, fetch });

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(
    state.crontabs.map(({ user, frequency, command }) => ({ user, frequency, command })),
    [RETRY_CRONTAB],
  );
  assert.match(result.stdout, /\+ crontab \(fixture, \* \* \* \* \*\): cd \/home\/fixture/u);

  // The key set and the crontab there: nothing to do, even with the .env
  // already holding the key.
  const again = await fixture.run(["ploi", "events"], { env, fetch });
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stdout, /already has .* and the delivery retry crontab/u);
  assert.equal(fetch.requests.filter(({ method }) => method === "POST").length, 1);
});

test("ploi events finds its retry crontab past Ploi's first page of crontabs, and adds none", async () => {
  // A shared server: 18 other crontabs first, so this Site's lands on page 2
  // of Ploi's default 15 a page (#219).
  const fixture = await site();
  const { fetch, state } = fakeProviders({
    state: {
      env: `${READY_ENV}PUBLICATION_EVENT_SECRET='${EVENT_KEY}'\n`,
      crontabs: [...otherSitesCrontabs(18), { id: 9, ...RETRY_CRONTAB }],
    },
  });
  const env = { PLOI_API_TOKEN: "ploi-secret", PUBLICATION_EVENT_SECRET: EVENT_KEY };

  const result = await fixture.run(["ploi", "events"], { env, fetch });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /already has .* and the delivery retry crontab/u);
  assert.doesNotMatch(result.stdout, /\+ crontab/u);
  assert.equal(state.crontabs.length, 19);
  assert.ok(!fetch.requests.some(({ method }) => method === "POST" || method === "PATCH"));
});

test("ploi events keeps an existing retry crontab and warns when it runs less often", async () => {
  const fixture = await site();
  const { fetch, state } = fakeProviders({
    state: {
      env: `${READY_ENV}PUBLICATION_EVENT_SECRET='${EVENT_KEY}'\n`,
      crontabs: [{ id: 9, ...RETRY_CRONTAB, frequency: "*/15 * * * *" }],
    },
  });
  const env = { PLOI_API_TOKEN: "ploi-secret", PUBLICATION_EVENT_SECRET: EVENT_KEY };

  const result = await fixture.run(["ploi", "events"], { env, fetch });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(state.crontabs.length, 1);
  assert.match(result.stderr, /runs at "\*\/15 \* \* \* \*", not every minute/u);
  assert.ok(!fetch.requests.some(({ method }) => method === "POST" || method === "PATCH"));
});

test("ploi events needs an event secret long enough for the Frontend, and --dry-run changes nothing", async () => {
  const fixture = await site();
  const { fetch, state } = fakeProviders();

  const missing = await fixture.run(["ploi", "events"], {
    env: { PLOI_API_TOKEN: "ploi-secret" },
    fetch,
  });
  const short = await fixture.run(["ploi", "events"], {
    env: { PLOI_API_TOKEN: "ploi-secret", PUBLICATION_EVENT_SECRET: "short" },
    fetch,
  });
  const dryRun = await fixture.run(["ploi", "events", "--dry-run"], {
    env: { PLOI_API_TOKEN: "ploi-secret", PUBLICATION_EVENT_SECRET: EVENT_KEY },
    fetch,
  });

  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /PUBLICATION_EVENT_SECRET is missing/u);
  assert.equal(short.code, 1);
  assert.match(short.stderr, /at least 32 characters/u);
  assert.ok(!short.stderr.includes("short'"));
  assert.equal(dryRun.code, 0, dryRun.stderr);
  assert.match(dryRun.stdout, /Dry run: nothing changed\./u);
  assert.match(dryRun.stdout, /\+ crontab/u);
  assert.equal(state.env, READY_ENV);
  assert.deepEqual(state.crontabs, []);
});

test("the Ploi workflows reject options they don't take", async () => {
  const fixture = await site();
  const result = await fixture.run(["ploi", "media", "--yes"]);
  assert.equal(result.code, 1);
  assert.equal(result.stderr, "gq: --yes is not valid for ploi media.\n");
});

test("ploi fonts reads the .env in the shape Ploi documents, { content }", async () => {
  const fixture = await fontsSite();
  const { fetch, state } = fakeProviders({ envField: "content" });

  const result = await fixture.run(["ploi", "fonts"], {
    env: { PLOI_API_TOKEN: "ploi-secret" },
    fetch,
    exec: fakeRegistry(),
  });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(state.env, `${READY_ENV}GETQUICK_GOOGLE_FONTS_API_KEY='${FONTS_KEY_VALUE}'\n`);
});

test("ploi fonts, media and events never write over an answer that isn't a .env", async () => {
  const fixture = await fontsSite();
  for (const command of [
    ["ploi", "fonts"],
    ["ploi", "media"],
    ["ploi", "events"],
  ]) {
    const { fetch, state } = fakeProviders({
      envField: "content",
      state: { env: "A = 1\n" },
    });
    const result = await fixture.run(command, {
      env: {
        PLOI_API_TOKEN: "ploi-secret",
        GETQUICK_GOOGLE_FONTS_API_KEY: "fonts-key",
        S3_UPLOADS_KEY: "k",
        S3_UPLOADS_SECRET: "s",
        PUBLICATION_EVENT_SECRET: "fixture-event-signing-key-0123456789abcdef",
      },
      fetch,
      exec: fakeRegistry(),
    });
    assert.equal(result.code, 1, command.join(" "));
    assert.match(result.stderr, /couldn't read the Ploi site's \.env/u, command.join(" "));
    assert.equal(state.env, "A = 1\n");
    assert.ok(!fetch.requests.some(({ method }) => method === "PATCH"), command.join(" "));
  }
});

// --- gq ploi backups ---------------------------------------------------------

const BACKUP_OPS = Object.freeze({ ...OPS, backups: { bucket: "fixture-db-backups" } });
const UPLOAD_KEY = Object.freeze({
  PLOI_API_TOKEN: "ploi-secret",
  BACKUPS_UPLOAD_R2_ACCESS_KEY_ID: "0123456789abcdef0123456789abcdef",
  BACKUPS_UPLOAD_R2_SECRET_ACCESS_KEY: "f".repeat(64),
});

test("ploi backups gives the server the upload key and the daily crontab, never showing the key", async () => {
  const fixture = await site({ ops: BACKUP_OPS });
  const { fetch, state } = fakeProviders();

  const result = await fixture.run(["ploi", "backups"], { env: UPLOAD_KEY, fetch });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(
    state.env,
    `${READY_ENV}${[
      `GQ_DB_BACKUP_R2_ACCESS_KEY_ID='${UPLOAD_KEY.BACKUPS_UPLOAD_R2_ACCESS_KEY_ID}'`,
      `GQ_DB_BACKUP_R2_SECRET_ACCESS_KEY='${UPLOAD_KEY.BACKUPS_UPLOAD_R2_SECRET_ACCESS_KEY}'`,
      "GQ_DB_BACKUP_R2_ENDPOINT='https://account-1.r2.cloudflarestorage.com'",
      "GQ_DB_BACKUP_BUCKET='fixture-db-backups'",
      "GQ_DB_BACKUP_PREFIX='db/fixture_staging/'",
    ].join("\n")}\n`,
  );
  const [crontab] = state.crontabs;
  assert.equal(crontab.user, "fixture");
  assert.match(crontab.frequency, /^\d{1,2} [1-4] \* \* \*$/u);
  assert.equal(
    crontab.command,
    'cd /home/fixture/admin.example.test && PATH="/usr/local/bin:$PATH" flock -n /home/fixture/.gq-db-backup-admin.example.test.lock bash deploy/ploi/db-backup.sh >> logs/db-backup.log 2>&1',
  );
  // The upload key wrote its probe under the Site's prefix, and couldn't list.
  assert.deepEqual(state.uploaded, ["/fixture-db-backups/db/fixture_staging/.gq-upload-check"]);
  for (const secret of Object.values(UPLOAD_KEY)) {
    assert.ok(!result.stdout.includes(secret) && !result.stderr.includes(secret));
  }

  const again = await fixture.run(["ploi", "backups"], { env: UPLOAD_KEY, fetch });
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stdout, /already backs up its database daily/u);
  assert.equal(state.crontabs.length, 1);
});

test("ploi backups warns when the upload key can list the bucket", async () => {
  const fixture = await site({ ops: BACKUP_OPS });
  const { fetch } = fakeProviders({ state: { uploadKeyLists: true } });

  const result = await fixture.run(["ploi", "backups"], { env: UPLOAD_KEY, fetch });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /the upload key can list fixture-db-backups: it should only write/u);
});

test("ploi backups --dry-run changes nothing; it needs the upload key and a bucket of its own", async () => {
  const { fetch, state } = fakeProviders();
  const dryRun = await (
    await site({ ops: BACKUP_OPS })
  ).run(["ploi", "backups", "--dry-run"], {
    env: UPLOAD_KEY,
    fetch,
  });
  assert.equal(dryRun.code, 0, dryRun.stderr);
  assert.match(dryRun.stdout, /~ GQ_DB_BACKUP_R2_SECRET_ACCESS_KEY/u);
  assert.match(dryRun.stdout, /\+ crontab \(fixture, /u);
  assert.equal(state.env, READY_ENV);
  assert.deepEqual(state.crontabs, []);

  const missing = await (
    await site({ ops: BACKUP_OPS })
  ).run(["ploi", "backups"], {
    env: { PLOI_API_TOKEN: "ploi-secret" },
    fetch,
  });
  assert.equal(missing.code, 1);
  assert.match(
    missing.stderr,
    /BACKUPS_UPLOAD_R2_ACCESS_KEY_ID .* are missing; run gq cloudflare backups/u,
  );

  const shared = await (
    await site({ ops: { ...OPS, backups: { bucket: "fixture-releases" } } })
  ).run(["ploi", "backups"], { env: UPLOAD_KEY, fetch });
  assert.equal(shared.code, 1);
  assert.match(shared.stderr, /backups.bucket is releases.bucket \(fixture-releases\)/u);
});
