// `gq cloudflare cms-edge` at the run() seam: a fixture site, an in-memory
// Cloudflare account (API tokens) and zone (its plan, SSL/TLS mode, DNS
// records and rate-limiting entrypoint) behind a recording fetch, and an
// in-memory Sigillo behind a recording exec. Nothing here reaches the network
// or a real zone.
import assert from "node:assert/strict";
import test from "node:test";

import {
  edgeCheckPermissions,
  edgeSetupPermissions,
  LOGIN_RULE_REF,
  loginRule,
} from "../../src/cloudflare/cms-edge.mjs";
import { createFixtureSite, recordingExec, recordingFetch } from "../support/fixture-site.mjs";

const SIGILLO = Object.freeze({
  apiUrl: "https://secrets.example.test",
  projectId: "PROJECT123",
  environments: { operations: "ops", staging: "stage" },
});

const OPS = Object.freeze({
  schemaVersion: 1,
  project: "fixture",
  variant: "content",
  sigillo: SIGILLO,
  domains: { admin: "admin.example.test", frontend: "www.example.test" },
  cloudflare: { accountId: "account-1", zoneId: "zone-1", zoneName: "example.test" },
});

const ENV = Object.freeze({ CLOUDFLARE_TOKEN_MANAGER_API_TOKEN: "manager-secret" });
const SIGILLO_BIN = "node_modules/.bin/sigillo";

function site(ops = OPS) {
  return createFixtureSite({
    ops,
    files: {
      "package.json": `${JSON.stringify({ devDependencies: { sigillo: "0.13.0" } })}\n`,
      [SIGILLO_BIN]: "#!/bin/sh\n",
    },
  });
}

const PERMISSION_GROUPS = [...new Set([...edgeCheckPermissions, ...edgeSetupPermissions])].map(
  (name, index) => ({ id: `group-${index}`, name }),
);

const RECORD = Object.freeze({
  id: "record-1",
  type: "A",
  name: "admin.example.test",
  content: "203.0.113.10",
  proxied: false,
  proxiable: true,
});

function fakeCloudflare({
  plan = "free",
  ssl = "strict",
  records = [RECORD],
  entrypoint = null,
  tokens = [],
  refuseRule = false,
} = {}) {
  const state = {
    tokens: tokens.map((token) => ({ status: "active", ...token })),
    records: structuredClone(records),
    entrypoint: structuredClone(entrypoint),
    created: [],
    deleted: [],
    patched: [],
    rules: [],
  };
  let next = 1;
  const fetch = recordingFetch(({ method, url, body, headers }) => {
    const { pathname, search } = new URL(url);
    const data = body === undefined ? undefined : JSON.parse(body);
    const ok = (result) => ({ success: true, result });
    const zonePrefix = "/client/v4/zones/zone-1";
    if (pathname.startsWith(zonePrefix)) {
      assert.notEqual(
        headers.Authorization,
        "Bearer manager-secret",
        "zones use a temporary token",
      );
      const path = `${pathname.slice(zonePrefix.length)}${search}`;
      if (method === "GET" && path === "") return ok({ id: "zone-1", plan: { legacy_id: plan } });
      if (method === "GET" && path === "/settings/ssl") return ok({ id: "ssl", value: ssl });
      if (method === "GET" && path === "/dns_records?name=admin.example.test") {
        return ok(state.records);
      }
      const record = /^\/dns_records\/([^/]+)$/u.exec(path);
      if (method === "PATCH" && record) {
        state.patched.push({ id: record[1], ...data });
        Object.assign(
          state.records.find((entry) => entry.id === record[1]),
          data,
        );
        return ok({});
      }
      if (path === "/rulesets/phases/http_ratelimit/entrypoint") {
        if (method === "GET") {
          return state.entrypoint ? ok(state.entrypoint) : new Response("{}", { status: 404 });
        }
        if (method === "PUT") {
          state.entrypoint = { id: "ruleset-new", rules: data.rules };
          state.rules.push({ method, ...data.rules[0] });
          return ok(state.entrypoint);
        }
      }
      if (method === "POST" && path === `/rulesets/${state.entrypoint?.id}/rules`) {
        if (refuseRule) {
          return new Response(
            JSON.stringify({
              success: false,
              errors: [{ message: "exceeded maximum number of rules in the phase" }],
            }),
            { status: 400 },
          );
        }
        state.rules.push({ method, ...data });
        return ok({});
      }
      const rule = /^\/rulesets\/([^/]+)\/rules\/([^/]+)$/u.exec(path);
      if (method === "PATCH" && rule) {
        state.rules.push({ method, id: rule[2], ...data });
        return ok({});
      }
      throw new Error(`Unexpected zone request: ${method} ${path}`);
    }
    const prefix = "/client/v4/accounts/account-1";
    assert.ok(pathname.startsWith(prefix), `outside the account: ${url}`);
    const path = `${pathname.slice(prefix.length)}${search}`;
    if (method === "GET" && path.startsWith("/tokens?")) {
      return {
        success: true,
        result: state.tokens,
        result_info: { page: 1, per_page: 50, total_pages: 1 },
      };
    }
    if (method === "GET" && path === "/tokens/permission_groups") return ok(PERMISSION_GROUPS);
    if (method === "POST" && path === "/tokens") {
      const token = { id: `token-${next}`, value: `value-${next}`, status: "active", ...data };
      next += 1;
      state.tokens.push(token);
      state.created.push(token);
      return ok(token);
    }
    const tokenId = /^\/tokens\/([^/]+)$/u.exec(path);
    if (method === "DELETE" && tokenId) {
      state.deleted.push(tokenId[1]);
      return ok({});
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
  return { fetch, state };
}

function fakeSigillo(stored = {}) {
  const secrets = { ...stored };
  const exec = recordingExec(({ command, args, input }) => {
    assert.ok(command.endsWith(SIGILLO_BIN), `unexpected child: ${command}`);
    assert.equal(args[args.indexOf("--env") + 1], "stage");
    if (args[0] === "secrets" && args[1] === "set") {
      assert.ok(!args.includes(input), "a value never goes in argv");
      secrets[args[2]] = input;
      return {};
    }
    if (args[0] === "secrets") return { stdout: Object.keys(secrets).join("\n") };
    return { code: 1, stderr: `unexpected sigillo ${args.join(" ")}` };
  });
  return { exec, secrets };
}

test("cloudflare cms-edge proxies the CMS hostname, adds the sign-in rule and stores a read-only check token", async () => {
  const fixture = await site();
  const { fetch, state } = fakeCloudflare();
  const { exec, secrets } = fakeSigillo();

  const result = await fixture.run(["cloudflare", "cms-edge"], { env: ENV, fetch, exec });

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(state.patched, [{ id: "record-1", proxied: true }]);
  assert.equal(state.rules.length, 1);
  assert.equal(state.rules[0].method, "PUT", "a zone without the entrypoint gets one");
  assert.equal(state.rules[0].ref, LOGIN_RULE_REF);
  assert.deepEqual(state.rules[0].ratelimit, loginRule("free").ratelimit);

  const [temporary, check] = state.created;
  assert.equal(temporary.name, "GETQUICK FIXTURE CMS edge setup (temporary)");
  assert.deepEqual(Object.keys(temporary.policies[0].resources), [
    "com.cloudflare.api.account.zone.zone-1",
  ]);
  assert.ok(temporary.expires_on);
  assert.deepEqual(state.deleted, [temporary.id]);
  assert.equal(check.name, "GETQUICK FIXTURE CMS Edge Check");
  assert.equal(check.policies.length, 1);
  assert.equal(check.policies[0].permission_groups.length, edgeCheckPermissions.length);
  assert.equal(secrets.CLOUDFLARE_EDGE_CHECK_API_TOKEN, check.value);
  assert.doesNotMatch(result.stdout, new RegExp(check.value, "u"));
  assert.match(result.stdout, /admin\.example\.test proxied \(A\); sign-in rate limit created/u);
  // The reminder about visitors' addresses: gq-config's throttling needs
  // nothing, real IP on the server is for logs.
  assert.match(
    result.stdout,
    /gq-config's failed-login throttling trusts Cloudflare's published ranges/u,
  );
  assert.match(result.stdout, /Recommended for logs .*real_ip_header CF-Connecting-IP/u);
});

test("cloudflare cms-edge gives a paid zone longer limits, beside the zone's other rules", async () => {
  const fixture = await site();
  const other = {
    id: "rule-x",
    ref: "api",
    expression: '(http.request.uri.path eq "/api")',
    ratelimit: {},
  };
  const { fetch, state } = fakeCloudflare({
    plan: "pro",
    records: [{ ...RECORD, proxied: true }],
    entrypoint: { id: "ruleset-1", rules: [other] },
  });
  const { exec } = fakeSigillo({ CLOUDFLARE_EDGE_CHECK_API_TOKEN: "stored" });

  const result = await fixture.run(["cloudflare", "cms-edge"], { env: ENV, fetch, exec });

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(state.patched, []);
  assert.equal(state.rules[0].method, "POST");
  assert.equal(state.rules[0].ratelimit.period, 60);
  assert.equal(state.rules[0].ratelimit.mitigation_timeout, 600);
  assert.match(result.stdout, /already proxied; sign-in rate limit added/u);
});

test("cloudflare cms-edge leaves a current rule, or a hand-made one on wp-login.php, alone; updates a stale one", async () => {
  const proxied = [{ ...RECORD, proxied: true }];
  const stored = { CLOUDFLARE_EDGE_CHECK_API_TOKEN: "stored" };
  const tokens = [{ id: "t1", name: "GETQUICK FIXTURE CMS Edge Check" }];

  for (const [rules, outcome, written] of [
    [[{ id: "r1", ...loginRule("free") }], /sign-in rate limit exists;/u, []],
    [
      [
        {
          id: "r2",
          description: "Login guard",
          expression: '(http.request.uri.path eq "/wp/wp-login.php")',
          ratelimit: { period: 60 },
        },
      ],
      /sign-in rate limit exists \(Login guard, not changed\)/u,
      [],
    ],
    [
      [
        {
          id: "r3",
          ...loginRule("free"),
          ratelimit: { ...loginRule("free").ratelimit, period: 60 },
        },
      ],
      /sign-in rate limit updated/u,
      ["PATCH"],
    ],
  ]) {
    const fixture = await site();
    const { fetch, state } = fakeCloudflare({
      records: proxied,
      tokens,
      entrypoint: { id: "ruleset-1", rules },
    });
    const result = await fixture.run(["cloudflare", "cms-edge"], {
      env: ENV,
      fetch,
      exec: fakeSigillo(stored).exec,
    });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, outcome);
    assert.deepEqual(
      state.rules.map(({ method }) => method),
      written,
    );
  }
});

test("cloudflare cms-edge refuses to proxy while SSL/TLS is Flexible, and never creates a record", async () => {
  for (const [options, reason] of [
    [{ ssl: "flexible" }, /SSL\/TLS encryption mode is flexible: set it to Full \(strict\)/u],
    [{ records: [] }, /no A, AAAA or CNAME record for admin\.example\.test/u],
  ]) {
    const fixture = await site();
    const { fetch, state } = fakeCloudflare(options);
    const result = await fixture.run(["cloudflare", "cms-edge"], {
      env: ENV,
      fetch,
      exec: fakeSigillo().exec,
    });
    assert.equal(result.code, 1);
    assert.match(result.stderr, reason);
    assert.deepEqual(state.patched, []);
    assert.equal(state.deleted.length, 1, "the temporary token is deleted anyway");
  }
});

test("cloudflare cms-edge says why Cloudflare refused the rule", async () => {
  const fixture = await site();
  const { fetch } = fakeCloudflare({
    records: [{ ...RECORD, proxied: true }],
    entrypoint: { id: "ruleset-1", rules: [{ id: "x", expression: "true", ratelimit: {} }] },
    refuseRule: true,
  });
  const result = await fixture.run(["cloudflare", "cms-edge"], {
    env: ENV,
    fetch,
    exec: fakeSigillo().exec,
  });
  assert.equal(result.code, 1);
  assert.match(
    result.stderr,
    /exceeded maximum number of rules .*a Free zone has one rate-limiting rule/u,
  );
});

test("cloudflare cms-edge --dry-run changes nothing", async () => {
  const fixture = await site();
  const { fetch, state } = fakeCloudflare();
  const { exec, secrets } = fakeSigillo();

  const result = await fixture.run(["cloudflare", "cms-edge", "--dry-run"], {
    env: ENV,
    fetch,
    exec,
  });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Dry run: nothing changed\./u);
  assert.deepEqual(state.created, []);
  assert.deepEqual(state.patched, []);
  assert.deepEqual(secrets, {});
});

test("cloudflare cms-edge needs the zone and a CMS hostname in it", async () => {
  for (const [ops, reason] of [
    [
      { ...OPS, cloudflare: { accountId: "account-1" } },
      /cloudflare\.accountId\/zoneId are required/u,
    ],
    [
      { ...OPS, domains: { ...OPS.domains, admin: "cms.client.test" } },
      /domains\.admin \(cms\.client\.test\) isn't in cloudflare\.zoneName \(example\.test\)/u,
    ],
  ]) {
    const fixture = await site(ops);
    const result = await fixture.run(["cloudflare", "cms-edge"], {
      env: ENV,
      fetch: fakeCloudflare().fetch,
      exec: fakeSigillo().exec,
    });
    assert.equal(result.code, 1);
    assert.match(result.stderr, reason);
  }
});
