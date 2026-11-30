// Unit tests of the provisioning plan and its actions against an in-memory Ploi.
// The command itself is covered at the run() seam in ploi-workflows.test.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import { redactKnownSecrets, withSecretScope } from "../../src/cli/secret-output.mjs";
import { createPloiServerClient } from "../../src/ploi/server-client.mjs";

import {
  applyAction,
  deploy,
  inspect,
  isEnvReady,
  planActions,
  renderEnv,
  syncDeployScript,
} from "../../src/ploi/provision.mjs";

const template = [
  "DB_NAME='larkspur'",
  "DB_USER='larkspur_user'",
  "DB_PASSWORD='replace-with-a-strong-password'",
  "WP_HOME='https://larkspur-admin.bnq.pt'",
  "AUTH_KEY='replace-me'",
  "NONCE_SALT='replace-me'",
].join("\n");

const config = {
  root: "/nonexistent",
  project: "larkspur",
  domain: "larkspur-admin.bnq.pt",
  frontendDomain: "larkspur-fe.bnq.pt",
  serverId: "1",
  siteId: "10",
  systemUser: "larkspur",
  projectRoot: "/",
  webDirectory: "/apps/cms/web",
  database: "larkspur_staging",
  deployScriptPath: "deploy/ploi/admin.sh",
  deployScript: "#!/usr/bin/env bash\necho deploy\n",
  envTemplate: template,
};

const domains = { adminDomain: "larkspur-admin.bnq.pt", frontendDomain: "larkspur-fe.bnq.pt" };
const readyEnv = renderEnv(template, { database: "larkspur_staging", password: "pw", ...domains });

// In-memory Ploi: GET/list read the fixture, everything else is recorded.
function fakeClient(fixture) {
  const writes = [];
  return {
    writes,
    async list(path) {
      return fixture.lists[path] ?? [];
    },
    async request(method, path, body, { allowNotFound = false } = {}) {
      if (method !== "GET") {
        writes.push({ method, path, body });
        return fixture.responses?.[`${method} ${path}`] ?? { data: {} };
      }
      // A path the fixture doesn't hold is Ploi's 404, which the client turns
      // into null when the caller allows it.
      if (!(path in fixture.gets)) return allowNotFound ? null : {};
      return fixture.gets[path];
    },
  };
}

function provisionedFixture() {
  const site = {
    id: 10,
    domain: config.domain,
    status: "active",
    system_user: "larkspur",
    web_directory: "/apps/cms/web",
    project_root: "/",
  };
  return {
    lists: {
      "/system-users": [{ name: "larkspur" }],
      "/sites": [site],
      "/databases": [{ id: 5, name: "larkspur_staging" }],
      "/sites/10/certificates": [{ type: "letsencrypt", status: "active" }],
      "/crontabs": [{ id: 3, ...WP_CRON_CRONTAB }],
    },
    gets: {
      "": { data: { ip_address: "203.0.113.7" } },
      "/sites/10": { data: site },
      "/sites/10/repository": {
        data: { repository: { provider: "none" } },
      },
      "/sites/10/env": { data: readyEnv },
      "/sites/10/deploy/script": { deploy_script: config.deployScript },
    },
  };
}

const WP_CRON_CRONTAB = {
  user: "larkspur",
  frequency: "* * * * *",
  command:
    'cd /home/larkspur/larkspur-admin.bnq.pt/apps/cms && PATH="/usr/local/bin:$PATH" flock -n /home/larkspur/.gq-wp-cron-larkspur-admin.bnq.pt.lock wp cron event run --due-now --quiet',
};

const resolvesToServer = async () => [{ address: "203.0.113.7" }];
const doesNotResolve = async () => {
  throw new Error("ENOTFOUND");
};

test("renders the .env with the database, password and unique salts", () => {
  let counter = 0;
  const env = renderEnv(
    `${template}\nGRAPHQL_CORS_ORIGINS='https://old.example'\nGETQUICK_FRONTEND_URL='https://old.example'`,
    {
      database: "larkspur_staging",
      password: "generated",
      adminDomain: "admin.example.test",
      frontendDomain: "fe.example.test",
      secret: () => `salt-${(counter += 1)}`,
    },
  );
  assert.match(env, /^WP_HOME='https:\/\/admin\.example\.test'$/mu);
  assert.match(env, /^GRAPHQL_CORS_ORIGINS='https:\/\/fe\.example\.test'$/mu);
  assert.match(env, /^GETQUICK_FRONTEND_URL='https:\/\/fe\.example\.test'$/mu);
  assert.match(env, /^DB_NAME='larkspur_staging'$/mu);
  assert.match(env, /^DB_USER='larkspur_staging'$/mu);
  assert.match(env, /^DB_PASSWORD='generated'$/mu);
  assert.match(env, /^AUTH_KEY='salt-1'$/mu);
  assert.match(env, /^NONCE_SALT='salt-2'$/mu);
  assert.ok(isEnvReady(env, "larkspur_staging"));
  assert.ok(!isEnvReady(template, "larkspur_staging"));
});

test("a fully provisioned site plans no changes and makes no writes", async () => {
  const client = fakeClient(provisionedFixture());
  const state = await inspect(client, config, resolvesToServer);
  const plan = planActions(config, state);

  assert.deepEqual(
    plan.filter((item) => item.kind !== "ok"),
    [],
  );
  assert.deepEqual(client.writes, []);
});

test("an empty server plans every resource, in dependency order", async () => {
  const client = fakeClient({
    lists: {},
    gets: { "": { data: { ip_address: "203.0.113.7" } } },
  });
  const state = await inspect(client, config, doesNotResolve);
  const plan = planActions(config, state);

  assert.deepEqual(
    plan.map((item) => `${item.kind}:${item.id}`),
    [
      "create:system-user",
      "create:site",
      "create:deployments",
      "create:database",
      "update:deploy-script",
      "create:wp-cron",
      "warn:certificate",
    ],
  );
});

test("never recreates an existing database whose password is unknown", async () => {
  const fixture = provisionedFixture();
  fixture.gets["/sites/10/env"] = { data: template };
  const state = await inspect(fakeClient(fixture), config, resolvesToServer);
  const plan = planActions(config, state);

  assert.equal(
    plan.find((item) => item.id === "database"),
    undefined,
  );
  assert.equal(plan.find((item) => item.id === "database-credentials").kind, "update");
});

test("reports drift without touching the site's system user", async () => {
  const fixture = provisionedFixture();
  const site = { ...fixture.gets["/sites/10"].data, system_user: "ploi", web_directory: "/web" };
  fixture.gets["/sites/10"] = { data: site };
  const state = await inspect(fakeClient(fixture), config, resolvesToServer);
  const plan = planActions(config, state);

  assert.equal(plan.find((item) => item.id === "site-user").kind, "warn");
  assert.equal(plan.find((item) => item.id === "site-paths").kind, "update");
});

test("writes the .env before creating the database, with matching credentials", async () => {
  const client = fakeClient({ lists: {}, gets: {} });
  const state = { site: { id: 10 } };
  await applyAction({ id: "database" }, { client, config, state });

  assert.deepEqual(
    client.writes.map((write) => `${write.method} ${write.path}`),
    ["PATCH /sites/10/env", "POST /databases"],
  );
  const [envWrite, databaseWrite] = client.writes;
  assert.ok(envWrite.body.content.includes(`DB_PASSWORD='${databaseWrite.body.password}'`));
  assert.equal(databaseWrite.body.name, "larkspur_staging");
  assert.equal(databaseWrite.body.site_id, 10);
});

test("waits for the new deploy log and reads its status marker", async () => {
  let polls = 0;
  const client = {
    async request(method, path) {
      if (method === "POST") return {};
      if (path.startsWith("/sites/10/log?")) {
        polls += 1;
        return { data: polls > 2 ? [{ id: 9, type: "deploy" }, { id: 3 }] : [{ id: 3 }] };
      }
      if (path === "/sites/10/log/9") {
        return { data: { content: "composer install\nLARKSPUR_DEPLOY_STATUS=success SHA=abc" } };
      }
      return {};
    },
  };

  const result = await deploy(client, 10, { project: "larkspur", pollMs: 1, timeoutMs: 1000 });
  assert.equal(result.status, "success");
  assert.equal(result.sha, "abc");
});

test("plans the switch from a git repository to custom deployments", async () => {
  const fixture = provisionedFixture();
  fixture.gets["/sites/10/repository"] = {
    data: {
      repository: { user: "Quick-Release", name: "larkspur", branch: "main", provider: "github" },
    },
  };
  const state = await inspect(fakeClient(fixture), config, resolvesToServer);
  const deployments = planActions(config, state).find((item) => item.id === "deployments");
  assert.equal(deployments.kind, "update");
  assert.match(deployments.title, /Quick-Release\/larkspur/u);
});

function repositoryClient({ env, failCustom = false, missing = false }) {
  const state = { env, repository: { provider: "github" }, writes: [] };
  state.client = {
    async request(method, path, body, { allowNotFound = false } = {}) {
      state.writes.push(`${method} ${path}`);
      // Ploi's 404 for a site without a .env.
      if (method === "GET" && path === "/sites/10/env" && missing) return allowNotFound ? null : {};
      if (method === "GET" && path === "/sites/10/env") return { data: state.env };
      if (method === "GET" && path === "/sites/10/repository")
        return { data: { repository: state.repository } };
      if (method === "DELETE") {
        state.env = "";
        state.repository = null;
      }
      if (method === "POST" && failCustom) throw new Error("422");
      if (method === "PATCH") state.env = body.content;
      return {};
    },
  };
  return state;
}

test("switching to custom deployments waits for removal and restores the .env", async () => {
  const ploi = repositoryClient({ env: "DB_NAME='larkspur_staging'" });
  const state = { site: { id: 10 }, repository: { provider: "github" } };
  await applyAction({ id: "deployments" }, { client: ploi.client, config, state, pollMs: 1 });

  assert.deepEqual(ploi.writes, [
    "GET /sites/10/env",
    "DELETE /sites/10/repository",
    "GET /sites/10/repository",
    "POST /sites/10/repository/custom-deployments",
    "GET /sites/10/env",
    "PATCH /sites/10/env",
  ]);
  assert.equal(ploi.env, "DB_NAME='larkspur_staging'");
  assert.deepEqual(state.repository, { provider: "none" });
});

test("restores the .env even when enabling custom deployments fails", async () => {
  const ploi = repositoryClient({ env: "DB_NAME='larkspur_staging'", failCustom: true });
  const state = { site: { id: 10 }, repository: { provider: "github" } };
  await assert.rejects(
    applyAction({ id: "deployments" }, { client: ploi.client, config, state, pollMs: 1 }),
    /422/u,
  );
  assert.equal(ploi.env, "DB_NAME='larkspur_staging'");
});

test("recreates the database user with the password written to the .env", async () => {
  let users = [{ id: 7, user: "larkspur_staging" }];
  const writes = [];
  const client = {
    async request(method, path, body, { allowNotFound = false } = {}) {
      // Ploi's 404: the site has no .env yet.
      if (method === "GET" && path === "/sites/10/env") return allowNotFound ? null : {};
      writes.push({ method, path, body });
      if (method === "GET") return { data: users };
      if (method === "DELETE") users = [];
      return {};
    },
  };
  const state = { site: { id: 10 }, database: { id: 5 } };
  await applyAction({ id: "database-credentials" }, { client, config, state, pollMs: 1 });

  const envWrite = writes.find((write) => write.method === "PATCH");
  const created = writes.find((write) => write.method === "POST");
  assert.equal(envWrite.path, "/sites/10/env");
  assert.ok(
    writes.some((write) => write.method === "DELETE" && write.path === "/databases/5/users/7"),
  );
  assert.equal(created.path, "/databases/5/users");
  assert.equal(created.body.user, "larkspur_staging");
  assert.ok(envWrite.body.content.includes(`DB_PASSWORD='${created.body.password}'`));
  assert.ok(writes.indexOf(envWrite) < writes.indexOf(created));
});

test("leaves a matching Ploi deploy script alone", async () => {
  const client = fakeClient(provisionedFixture());
  assert.equal(await syncDeployScript(client, "10", `${config.deployScript}\n`), false);
  assert.deepEqual(client.writes, []);
});

test("replaces a stale Ploi deploy script before deploying", async () => {
  const fixture = provisionedFixture();
  fixture.gets["/sites/10/deploy/script"] = { deploy_script: "#!/usr/bin/env bash\necho old\n" };
  const client = fakeClient(fixture);
  assert.equal(await syncDeployScript(client, "10", config.deployScript), true);
  assert.deepEqual(client.writes, [
    {
      method: "PATCH",
      path: "/sites/10/deploy/script",
      body: { deploy_script: config.deployScript },
    },
  ]);
});

test("adds the WP-Cron crontab as the site's user, every minute", async () => {
  const fixture = provisionedFixture();
  fixture.lists["/crontabs"] = [
    { id: 4, user: "larkspur", frequency: "* * * * *", command: "other job" },
  ];
  const client = fakeClient(fixture);
  const state = await inspect(client, config, resolvesToServer);
  const plan = planActions(config, state);
  const step = plan.find((item) => item.id === "wp-cron");

  assert.equal(step.kind, "create");
  await applyAction(step, { client, config, state });
  assert.deepEqual(client.writes, [{ method: "POST", path: "/crontabs", body: WP_CRON_CRONTAB }]);
});

test("never rewrites a .env Ploi answered without one: only a 404 means it's missing", async () => {
  for (const answer of [
    {},
    { content: "" },
    { content: "  \n" },
    { data: null },
    { content: "Permission denied" },
    { content: "Error=Permission denied" },
    { content: "<html>Server Error</html>" },
  ]) {
    const fixture = provisionedFixture();
    fixture.gets["/sites/10/env"] = answer;
    const state = await inspect(fakeClient(fixture), config, resolvesToServer);
    const plan = planActions(config, state);
    assert.equal(
      plan.find((item) => item.id === "database-credentials"),
      undefined,
      JSON.stringify(answer),
    );
    assert.equal(
      plan.find((item) => item.id === "database"),
      undefined,
    );
    const unreadable = plan.find((item) => item.id === "env-unreadable");
    assert.equal(unreadable?.kind, "warn", JSON.stringify(answer));
    assert.match(unreadable.title, /couldn't read the site \.env/u);
  }

  // Ploi's 404: the site has no .env yet, so it is written from the template.
  const missing = provisionedFixture();
  delete missing.gets["/sites/10/env"];
  const plan = planActions(config, await inspect(fakeClient(missing), config, resolvesToServer));
  assert.equal(plan.find((item) => item.id === "database-credentials").kind, "update");
});

test("Ploi's client answers null only for an allowed 404, never for a body that is JSON null", async () => {
  const fetch = async (url) =>
    String(url).endsWith("/missing")
      ? new Response("", { status: 404 })
      : new Response("null", { status: 200, headers: { "content-type": "application/json" } });
  const client = createPloiServerClient({ token: "ploi-secret", serverId: "1", fetch });
  assert.equal(await client.request("GET", "/missing", undefined, { allowNotFound: true }), null);
  assert.deepEqual(
    await client.request("GET", "/sites/10/env", undefined, { allowNotFound: true }),
    {},
  );
});

test("a generated database password never reaches output, even in Ploi's refusal", async () => {
  await withSecretScope(async () => {
    let password;
    const client = {
      async request(method, path, body, { allowNotFound = false } = {}) {
        if (method === "GET" && path === "/sites/10/env") return allowNotFound ? null : {};
        if (method === "POST" && path === "/databases") {
          password = body.password;
          throw new Error(
            `Ploi POST /databases failed with 422: the password ${password} is invalid`,
          );
        }
        return { data: {} };
      },
    };
    const error = await applyAction(
      { id: "database" },
      { client, config, state: { site: { id: 10 }, envStatus: "missing" } },
    ).then(
      () => assert.fail("expected the refusal"),
      (caught) => caught,
    );
    assert.ok(password);
    assert.ok(!redactKnownSecrets(error.message).includes(password));
  });
});

test("repairs the database credentials inside the existing .env, keeping every other line", async () => {
  const existing = [
    "DB_NAME='old_name'",
    "DB_USER='old_name'",
    "DB_PASSWORD='old'",
    "WP_HOME='https://custom.example.test'",
    "AUTH_KEY='kept-salt'",
    "GQ_TELEMETRY_DISABLED='1'",
    "CUSTOM_SETTING='kept'",
    "",
  ].join("\n");
  const fixture = provisionedFixture();
  fixture.gets["/sites/10/env"] = { content: existing };
  const client = fakeClient(fixture);
  const state = await inspect(client, config, resolvesToServer);
  assert.equal(
    planActions(config, state).find((item) => item.id === "database-credentials").kind,
    "update",
  );

  await applyAction({ id: "database-credentials" }, { client, config, state, pollMs: 1 });

  const envWrite = client.writes.find((write) => write.path === "/sites/10/env");
  const userWrite = client.writes.find(
    (write) => write.path === "/databases/5/users" && write.method === "POST",
  );
  const env = envWrite.body.content;
  assert.match(env, /^DB_NAME='larkspur_staging'$/mu);
  assert.match(env, /^DB_USER='larkspur_staging'$/mu);
  assert.match(env, new RegExp(`^DB_PASSWORD='${userWrite.body.password}'$`, "mu"));
  for (const kept of [
    "WP_HOME='https://custom.example.test'",
    "AUTH_KEY='kept-salt'",
    "GQ_TELEMETRY_DISABLED='1'",
    "CUSTOM_SETTING='kept'",
  ]) {
    assert.ok(env.includes(kept), kept);
  }
});

test("a .env is ready by its parsed DB_NAME, however it is quoted", () => {
  for (const line of [
    "DB_NAME='larkspur_staging'",
    'DB_NAME="larkspur_staging"',
    "DB_NAME=larkspur_staging",
    "export DB_NAME=larkspur_staging # the main one",
    "DB_NAME='old'\nDB_NAME='larkspur_staging'",
  ]) {
    assert.ok(isEnvReady(`${line}\nAUTH_KEY='salt'\n`, "larkspur_staging"), line);
  }
  assert.ok(!isEnvReady("# DB_NAME='larkspur_staging'\nAUTH_KEY='salt'\n", "larkspur_staging"));
  // phpdotenv's immutable writer still lets a file's later assignment win.
  assert.ok(!isEnvReady("DB_NAME='larkspur_staging'\nDB_NAME='old'\n", "larkspur_staging"));
  assert.ok(
    !isEnvReady("DB_NAME = larkspur_staging\n", "larkspur_staging"),
    "not a .env gq may edit",
  );
});

test("never removes the git repository without a readable .env to restore, or Ploi's 404", async () => {
  const unreadable = repositoryClient({ env: "Permission denied" });
  const state = { site: { id: 10 }, repository: { provider: "github" } };
  await assert.rejects(
    applyAction({ id: "deployments" }, { client: unreadable.client, config, state, pollMs: 1 }),
    /couldn't read the site \.env/u,
  );
  assert.ok(!unreadable.writes.some((write) => write.startsWith("DELETE")));

  const missing = repositoryClient({ env: null, missing: true });
  await applyAction(
    { id: "deployments" },
    {
      client: missing.client,
      config,
      state: { site: { id: 10 }, repository: { provider: "github" } },
      pollMs: 1,
    },
  );
  assert.ok(missing.writes.includes("DELETE /sites/10/repository"));
});

test("a database step on a site made in the same run reads its .env first, and stops on one it can't read", async () => {
  for (const [answer, outcome] of [
    [null, "template"],
    [{ content: "Permission denied" }, "refused"],
    [{ content: "CUSTOM='kept'\n" }, "repaired"],
  ]) {
    const writes = [];
    const client = {
      async request(method, path, body, { allowNotFound = false } = {}) {
        if (method === "GET" && path === "/sites/10/env")
          return answer === null ? (allowNotFound ? null : {}) : answer;
        writes.push({ method, path, body });
        return { data: {} };
      },
    };
    const run = applyAction({ id: "database" }, { client, config, state: { site: { id: 10 } } });
    if (outcome === "refused") {
      await assert.rejects(run, /couldn't read the site \.env/u);
      assert.equal(writes.length, 0);
      continue;
    }
    await run;
    const env = writes.find(({ path }) => path === "/sites/10/env").body.content;
    if (outcome === "repaired") assert.match(env, /^CUSTOM='kept'$/mu);
    else assert.match(env, /^DB_NAME='larkspur_staging'$/mu);
  }
});

test("the switch to custom deployments restores the .env even when the read after it fails", async () => {
  const ploi = repositoryClient({ env: "DB_NAME='larkspur_staging'\n" });
  const request = ploi.client.request;
  let reads = 0;
  ploi.client.request = async (method, path, ...rest) => {
    if (method === "GET" && path === "/sites/10/env" && (reads += 1) > 1)
      throw new Error("Ploi GET .env failed with HTTP 500");
    return request(method, path, ...rest);
  };
  await applyAction(
    { id: "deployments" },
    {
      client: ploi.client,
      config,
      state: { site: { id: 10 }, repository: { provider: "github" } },
      pollMs: 1,
    },
  ).catch(() => {});
  assert.ok(ploi.writes.includes("PATCH /sites/10/env"));
  assert.equal(ploi.env, "DB_NAME='larkspur_staging'\n");
});

test("a database step re-reads the .env just before writing it, never trusting inspection", async () => {
  const writes = [];
  const client = {
    async request(method, path, body) {
      if (method === "GET" && path === "/sites/10/env") return { content: "CUSTOM='kept'\n" };
      if (method === "GET") return { data: [] };
      writes.push({ method, path, body });
      return { data: {} };
    },
  };
  // Inspection saw Ploi's 404; a .env has appeared since.
  const state = { site: { id: 10 }, database: { id: 5 }, envStatus: "missing" };
  await applyAction({ id: "database-credentials" }, { client, config, state, pollMs: 1 });
  const env = writes.find(({ path }) => path === "/sites/10/env").body.content;
  assert.match(env, /^CUSTOM='kept'$/mu);
});

test("repair generates only WordPress's salts, never touching another placeholder-looking value", async () => {
  const existing = [
    "DB_NAME='old'",
    "GQ_TELEMETRY_PRIVATE_KEY='replace-me'",
    "GQ_TELEMETRY_PRIVATE_KEY='valid-later-seed'",
    "AUTH_KEY='replace-me'",
    "",
  ].join("\n");
  const writes = [];
  const client = {
    async request(method, path, body) {
      if (method === "GET" && path === "/sites/10/env") return { content: existing };
      if (method === "GET") return { data: [] };
      writes.push({ method, path, body });
      return { data: {} };
    },
  };
  const state = { site: { id: 10 }, database: { id: 5 } };
  await applyAction({ id: "database-credentials" }, { client, config, state, pollMs: 1 });
  const env = writes.find(({ path }) => path === "/sites/10/env").body.content;
  assert.match(env, /^GQ_TELEMETRY_PRIVATE_KEY='valid-later-seed'$/mu);
  assert.match(env, /^GQ_TELEMETRY_PRIVATE_KEY='replace-me'$/mu, "left as it was");
  assert.doesNotMatch(env, /^AUTH_KEY='replace-me'$/mu);
});

test("the template render generates only WordPress's salts and is checked before it's written", () => {
  const rendered = renderEnv(`${template}\nSTRIPE_KEY='keep-me'\n`, {
    database: "larkspur_staging",
    password: "pw",
    adminDomain: "admin.example.test",
    frontendDomain: "fe.example.test",
  });
  assert.match(rendered, /^STRIPE_KEY='keep-me'$/mu);
  assert.throws(
    () =>
      renderEnv(`${template}\nSTRIPE_KEY='replace-me'\n`, {
        database: "larkspur_staging",
        password: "pw",
        adminDomain: "a.test",
        frontendDomain: "f.test",
      }),
    /placeholders/u,
  );
  assert.throws(
    () =>
      renderEnv(template.replace(/^DB_NAME=.*$/mu, "DB_NAME = x"), {
        database: "larkspur_staging",
        password: "pw",
        adminDomain: "a.test",
        frontendDomain: "f.test",
      }),
    /template/u,
  );
});
