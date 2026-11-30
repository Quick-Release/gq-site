// Ploi provider commands through run(): log requests, confirmation, dry-run,
// catalog access, pagination and site-root-relative request bodies.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import packageJson from "../../package.json" with { type: "json" };
import {
  createFixtureSite,
  json,
  recordingFetch,
  runGq,
  temporaryDirectory,
} from "../support/fixture-site.mjs";

const PLOI_TOKEN = { PLOI_API_TOKEN: "ploi-secret" };

test("pnpm ploi:log's form reads the site log as JSON", async () => {
  const fixture = await createFixtureSite();
  const log = { data: [{ id: 1, description: "Deployed" }] };
  const fetch = recordingFetch(() => log);

  const result = await fixture.run(["ploi", "api", "sites.log-site", "--per-page", "5"], {
    env: PLOI_TOKEN,
    fetch,
  });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, `${JSON.stringify(log, null, 2)}\n`);
  assert.deepEqual(
    fetch.requests.map(({ method, url }) => [method, url]),
    [["GET", "https://ploi.io/api/servers/12/sites/34/log?per_page=5"]],
  );
});

test("ploi api refuses a mutation without --yes and sends nothing", async () => {
  const fixture = await createFixtureSite();
  const argv = ["ploi", "api", "sites.update-site", "--data", '{"web_directory":"/dist"}'];

  const refused = await fixture.run(argv, { env: PLOI_TOKEN });
  assert.equal(refused.code, 1);
  assert.equal(
    refused.stderr,
    "gq: sites.update-site changes remote state. Re-run with --yes or inspect it with --dry-run.\n",
  );
  assert.equal(refused.fetch.requests.length, 0);

  const fetch = recordingFetch(() => ({ data: { id: 34 } }));
  const confirmed = await fixture.run([...argv, "--yes"], { env: PLOI_TOKEN, fetch });
  assert.equal(confirmed.code, 0, confirmed.stderr);
  assert.deepEqual(fetch.requests, [
    {
      method: "PATCH",
      url: "https://ploi.io/api/servers/12/sites/34",
      headers: {
        Authorization: "Bearer ploi-secret",
        Accept: "application/json",
        "User-Agent": `gq-site/${packageJson.version}`,
        "Content-Type": "application/json",
      },
      body: '{"web_directory":"/dist"}',
    },
  ]);
});

test("ploi api --dry-run prints the request instead of sending it", async () => {
  const fixture = await createFixtureSite({
    files: { "requests/deploy.json": '{"branch":"main"}\n' },
  });

  const result = await fixture.run(
    ["ploi", "api", "sites.update-site", "--data-file", "requests/deploy.json", "--dry-run"],
    { env: PLOI_TOKEN },
  );

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    operation: "sites.update-site",
    method: "PATCH",
    url: "https://ploi.io/api/servers/12/sites/34",
    body: { branch: "main" },
  });
  assert.equal(result.fetch.requests.length, 0);
});

test("ploi api list and describe need no project or token", async () => {
  const cwd = await temporaryDirectory();

  const described = await runGq(["ploi", "api", "describe", "servers.list-servers", "--json"], {
    cwd,
  });
  assert.equal(described.code, 0, described.stderr);
  assert.deepEqual(JSON.parse(described.stdout), {
    id: "servers.list-servers",
    method: "GET",
    path: "/api/servers",
    sourceUrl: "https://developers.ploi.io/servers/list-servers",
    summary: JSON.parse(described.stdout).summary,
    pathParameters: "",
    mutationRequiresConfirmation: false,
  });

  const listed = await runGq(["ploi", "api", "list", "--group", "aliases", "--json"], { cwd });
  assert.deepEqual(
    JSON.parse(listed.stdout).map(({ id }) => id),
    ["aliases.create-alias", "aliases.delete-alias", "aliases.list-aliases"],
  );
});

test("ploi api --all follows pagination within the API", async () => {
  const fixture = await createFixtureSite();
  const fetch = recordingFetch(({ url }) =>
    new URL(url).searchParams.get("page") === "2"
      ? { data: [{ id: 2 }], links: { next: null } }
      : { data: [{ id: 1 }], links: { next: "https://ploi.io/api/servers?page=2" } },
  );

  const result = await fixture.run(["ploi", "api", "servers.list-servers", "--all"], {
    env: PLOI_TOKEN,
    fetch,
  });

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ id: 1 }, { id: 2 }]);
  assert.deepEqual(
    fetch.requests.map(({ url }) => url),
    ["https://ploi.io/api/servers", "https://ploi.io/api/servers?page=2"],
  );
});

test("--data-file resolves against the site root, not the invocation directory", async () => {
  const fixture = await createFixtureSite();
  await writeFile(fixture.path("body.json"), '{"a":1}');
  const nested = fixture.path("apps");
  await mkdir(nested);

  const result = await runGq(
    ["ploi", "api", "sites.update-site", "--data-file", "body.json", "--dry-run"],
    { cwd: nested, env: PLOI_TOKEN },
  );

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).body, { a: 1 });
});

test("ploi api shows a refused request's validation errors, redacted", async () => {
  const fixture = await createFixtureSite();
  const fetch = recordingFetch(() =>
    json(
      {
        message: "The given data was invalid.",
        errors: {
          domain: ["The domain has already been taken."],
          webhook_url: ["https://hooks.example.test/deploy?token=wh-secret is unreachable."],
        },
      },
      422,
    ),
  );

  const result = await fixture.run(
    ["ploi", "api", "sites.update-site", "--data", '{"domain":"taken.example"}', "--yes"],
    { env: PLOI_TOKEN, fetch },
  );

  assert.equal(result.code, 1);
  assert.equal(
    result.stderr,
    "gq: The given data was invalid. (domain: The domain has already been taken.; webhook_url: https://hooks.example.test/deploy?token=[redacted] is unreachable.)\n",
  );
});

test("ploi api redacts credentials in URL query parameters of a response", async () => {
  const fixture = await createFixtureSite();
  const fetch = recordingFetch(() => ({
    data: {
      id: 34,
      domain: "example.com",
      deploy_webhook_url:
        "https://ploi.io/webhooks/servers/12/sites/34/deploy?token=wh-secret&branch=main",
      notes: "signed https://cdn.example.com/a.zip?X-Amz-Signature=abc&api_key=k1#top",
    },
  }));

  const result = await fixture.run(["ploi", "api", "sites.get-site"], { env: PLOI_TOKEN, fetch });

  assert.equal(result.code, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /wh-secret|abc|k1/);
  assert.deepEqual(JSON.parse(result.stdout), {
    data: {
      id: 34,
      domain: "example.com",
      deploy_webhook_url:
        "https://ploi.io/webhooks/servers/12/sites/34/deploy?token=[redacted]&branch=main",
      notes:
        "signed https://cdn.example.com/a.zip?X-Amz-Signature=[redacted]&api_key=[redacted]#top",
    },
  });
});

test("ploi api redacts fields named as secrets and keeps the response's shape", async () => {
  const fixture = await createFixtureSite();
  const fetch = recordingFetch(() => ({
    data: [
      {
        id: 7,
        name: "shop",
        password: "db-pass",
        apiToken: 12345,
        private_key: "-----BEGIN KEY-----",
        webhook_secret: "",
        is_private: true,
        secrets: ["one", { value: "two" }],
        password_reset_at: null,
      },
    ],
  }));

  const result = await fixture.run(["ploi", "api", "databases.list-databases"], {
    env: PLOI_TOKEN,
    fetch,
  });

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    data: [
      {
        id: 7,
        name: "shop",
        password: "[redacted]",
        apiToken: "[redacted]",
        private_key: "[redacted]",
        webhook_secret: "[redacted]",
        is_private: true,
        secrets: ["[redacted]", { value: "[redacted]" }],
        password_reset_at: null,
      },
    ],
  });
});

test("ploi api --dry-run redacts credentials in the request it prints", async () => {
  const fixture = await createFixtureSite();

  const result = await fixture.run(
    [
      "ploi",
      "api",
      "databases.create-database",
      "--data",
      '{"name":"shop","user":"shop","password":"db-pass"}',
      "--query",
      "token=q-secret",
      "--dry-run",
    ],
    { env: PLOI_TOKEN },
  );

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    operation: "databases.create-database",
    method: "POST",
    url: "https://ploi.io/api/servers/12/databases?token=[redacted]",
    body: { name: "shop", user: "shop", password: "[redacted]" },
  });
});

test("ploi api redacts secret values in a .env it prints, keeping every other line", async () => {
  const fixture = await createFixtureSite();
  const seed = "SENTINEL-telemetry-seed-0123456789abcdef";
  const fetch = recordingFetch(() => ({
    content: [
      "WP_HOME='https://admin.example.test'",
      `GQ_TELEMETRY_PRIVATE_KEY='${seed}'`,
      "DB_PASSWORD=hunter2",
      "AUTH_SALT='pepper'",
      "GQ_TELEMETRY_SITE_ID='fixture'",
      "",
    ].join("\n"),
  }));

  const result = await fixture.run(["ploi", "api", "environment.get-env-from-site"], {
    env: PLOI_TOKEN,
    fetch,
  });

  assert.equal(result.code, 0, result.stderr);
  assert.ok(!result.stdout.includes(seed) && !result.stderr.includes(seed));
  assert.doesNotMatch(result.stdout, /hunter2|pepper/u);
  assertSummaryOnly(result);
});

test("ploi api masks secret .env values however they're written, and in a refused request's errors", async () => {
  const fixture = await createFixtureSite();
  const sentinels = ["spaced-sentinel", "lower-sentinel", "multi-line-sentinel", "error-sentinel"];
  const fetch = recordingFetch(() => ({
    content: [
      "WP_HOME='https://admin.example.test'",
      "SECRET_TOKEN = spaced-sentinel",
      "db_password=lower-sentinel",
      'SIGNING_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----',
      "multi-line-sentinel",
      '-----END PRIVATE KEY-----"',
      "GQ_TELEMETRY_SITE_ID='fixture'",
    ].join("\n"),
  }));
  const read = await fixture.run(["ploi", "api", "environment.get-env-from-site"], {
    env: PLOI_TOKEN,
    fetch,
  });
  assert.equal(read.code, 0, read.stderr);
  for (const sentinel of sentinels) assert.ok(!read.stdout.includes(sentinel), sentinel);
  assertSummaryOnly(read);

  const refused = recordingFetch(() =>
    json(
      {
        message: "The given data was invalid.",
        errors: { content: ["Not saved: GQ_TELEMETRY_PRIVATE_KEY='error-sentinel' is too long."] },
      },
      422,
    ),
  );
  const write = await fixture.run(
    [
      "ploi",
      "api",
      "environment.update-env-from-site",
      "--data",
      '{"content":"GQ_TELEMETRY_PRIVATE_KEY=\'error-sentinel\'"}',
      "--yes",
    ],
    { env: PLOI_TOKEN, fetch: refused },
  );
  assert.equal(write.code, 1);
  assert.ok(!write.stderr.includes("error-sentinel") && !write.stdout.includes("error-sentinel"));
  assert.match(write.stderr, /HTTP 422/u);
});

test("ploi api masks each secret .env value even right after an empty or odd line", async () => {
  const fixture = await createFixtureSite();
  const sentinels = [
    ...["seed-a", "pw-b", "salt-c", "secret-d", "token-e"],
    ...["nbsp-f", "paren-g", "comma-h", "semi-i", "escaped-j", "open-k", "tick-l", "wide-m"],
  ];
  const fetch = recordingFetch(() => ({
    content: [
      "NBSP_PASSWORD=\u00a0x nbsp-f",
      "PAREN_SECRET=ab)paren-g",
      "COMMA_SECRET=ab,comma-h",
      "SEMI_SECRET=ab;semi-i",
      "ESCAPED_SECRET=ab\\ escaped-j",
      'OPEN_SECRET="unterminated open-k',
      "TICK_SECRET=`tick-l`",
      "WIDE_SECRET\u3000=\u3000wide-m",
      "EMPTY=",
      "GQ_TELEMETRY_PRIVATE_KEY=seed-a",
      "BLANK=''",
      "DB_PASSWORD=pw-b",
      "SPACED= ",
      "AUTH_SALT='salt-c'",
      "# NOTE=",
      "NEXT_SECRET=secret-d",
      "",
      "API_TOKEN=token-e",
    ].join("\n"),
  }));

  const result = await fixture.run(["ploi", "api", "environment.get-env-from-site"], {
    env: PLOI_TOKEN,
    fetch,
  });

  assert.equal(result.code, 0, result.stderr);
  for (const sentinel of sentinels) assert.ok(!result.stdout.includes(sentinel), sentinel);
  assertSummaryOnly(result);
});

// --- Default-deny .env output (re-review #204) ---------------------------------

async function printedEnv(fixture, answer) {
  const result = await fixture.run(["ploi", "api", "environment.get-env-from-site"], {
    env: PLOI_TOKEN,
    fetch: recordingFetch(() => answer),
  });
  assert.equal(result.code, 0, result.stderr);
  return result;
}

// What a .env read prints: one fixed line, never a name, value or other text.
function assertSummaryOnly(result) {
  const printed = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(printed), ["operation", "summary"]);
  assert.match(
    printed.summary,
    /^The \.env has \d+ assignments?; view it in the Ploi dashboard\.$/u,
  );
}

test("ploi api prints a .env's values only for non-secret names, whatever surrounds the seed", async () => {
  const fixture = await createFixtureSite();
  const repros = [
    "MODE=production; GQ_TELEMETRY_PRIVATE_KEY=seed-one-0123456789",
    "EMPTY=\u2028GQ_TELEMETRY_PRIVATE_KEY=seed-two-0123456789",
    'GQ_TELEMETRY_PRIVATE_KEY="seed-three-0123456789"',
    'NOTES="a\nGQ_TELEMETRY_PRIVATE_KEY=seed-four-0123456789\nb"',
    "WP_HOME='https://admin.example.test'\r\nGQ_TELEMETRY_PRIVATE_KEY=seed-five-0123456789\r\n",
  ];
  for (const content of repros) {
    const seed = /seed-[a-z]+-0123456789/u.exec(content)[0];
    for (const answer of [{ content }, { content: JSON.stringify(content) }, { data: content }]) {
      const result = await printedEnv(fixture, answer);
      assert.ok(!result.stdout.includes(seed), `${JSON.stringify(answer)} printed the seed`);
    }
  }

  const kept = await printedEnv(fixture, {
    content:
      "WP_HOME='https://admin.example.test'\nGQ_TELEMETRY_SITE_ID='fixture'\nMODE=production\n",
  });
  assertSummaryOnly(kept);
});

test("ploi api never prints the seed, for any text around it (seeded property test)", async () => {
  const fixture = await createFixtureSite();
  const seed = "SENTINELseedSENTINEL0123456789abcdef";
  // A small deterministic PRNG, so a failure reproduces.
  let state = 20261130;
  const random = (n) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state % n;
  };
  const pieces = [
    ..."=;:,()'\"`\\ \t\r\n\u2028\u2029\u00a0\u3000#$",
    "export ",
    "MODE",
    "EMPTY",
    "X_1",
    "value",
    "\\n",
  ];
  const noise = () =>
    Array.from({ length: random(12) }, () => pieces[random(pieces.length)]).join("");
  const forms = [
    (s) => `GQ_TELEMETRY_PRIVATE_KEY=${s}`,
    (s) => `export GQ_TELEMETRY_PRIVATE_KEY = '${s}'`,
    (s) => `GQ_TELEMETRY_PRIVATE_KEY="${s}"`,
    (s) => `NOTES="${s}"`,
    (s) => s,
  ];
  for (let run = 0; run < 300; run += 1) {
    const content = `${noise()}${forms[random(forms.length)](seed)}${noise()}`;
    const answer = random(3) === 0 ? { content: JSON.stringify(content) } : { content };
    const result = await printedEnv(fixture, answer);
    assert.ok(
      !result.stdout.includes(seed) && !result.stderr.includes(seed),
      `printed the seed for ${JSON.stringify(content)}`,
    );
  }
});

test("ploi api never prints Ploi's answer to a .env write, only its status", async () => {
  const fixture = await createFixtureSite();
  const seed = "seed-in-a-422-0123456789";
  const refused = recordingFetch(() =>
    json(
      { message: `MODE=production; GQ_TELEMETRY_PRIVATE_KEY=${seed}`, errors: { content: [seed] } },
      422,
    ),
  );

  const result = await fixture.run(
    ["ploi", "api", "environment.update-env-from-site", "--data", '{"content":"X=1"}', "--yes"],
    { env: PLOI_TOKEN, fetch: refused },
  );

  assert.equal(result.code, 1);
  assert.ok(!result.stderr.includes(seed) && !result.stdout.includes(seed));
  assert.match(result.stderr, /HTTP 422/u);
});

test("ploi api shows an allowed name's value only when it's one plain value on its own line", async () => {
  const fixture = await createFixtureSite();
  const seed = "allowlist-seed-0123456789";
  const leaks = [
    `WP_ENV=production; SENTRY_DSN=https://${seed}@sentry.io/1`,
    `WP_HOME="https://x" SENTRY_DSN=${seed}`,
    `WP_HOME="https://x\nDB_PASSWORD="${seed}"`,
    `WP_ENV=prod # ${seed}`,
    `DB_HOST=mysql://root:${seed}@db`,
  ];
  for (const content of leaks) {
    const result = await printedEnv(fixture, { content });
    assert.ok(!result.stdout.includes(seed), `${JSON.stringify(content)} printed the seed`);
  }
  for (const answer of [{ file: `SENTRY_DSN=${seed}` }, { data: { other: `X=${seed}` } }]) {
    const result = await printedEnv(fixture, answer);
    assert.ok(!result.stdout.includes(seed), `${JSON.stringify(answer)} printed the seed`);
  }
  const dryRun = await fixture.run(
    [
      "ploi",
      "api",
      "environment.update-env-from-site",
      "--data",
      JSON.stringify({ file: `SENTRY_DSN=${seed}` }),
      "--dry-run",
    ],
    { env: PLOI_TOKEN },
  );
  assert.equal(dryRun.code, 0, dryRun.stderr);
  assert.ok(!dryRun.stdout.includes(seed));

  const plain = await printedEnv(fixture, {
    content:
      "WP_HOME='https://admin.example.test'\nGRAPHQL_CORS_ORIGINS=https://a.test,https://b.test\n",
  });
  assertSummaryOnly(plain);
});

// --- Round 4: names only -------------------------------------------------------

test("ploi api prints a .env's variable names only, never a value or a line that isn't one", async () => {
  const fixture = await createFixtureSite();
  const base64Seed = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ABCDEFG=";
  const keySeed = "c2VlZC1hcy1hLWtleQ+/c2VlZC1hcy1hLWtleQ==";
  const result = await printedEnv(fixture, {
    content: [
      "WP_HOME='https://admin.example.test'",
      base64Seed,
      `${base64Seed}=`,
      "# a comment",
      "NOTES.VALUE=dotted",
      "",
    ].join("\n"),
    [keySeed]: "x",
    [base64Seed]: "y",
  });

  assertSummaryOnly(result);
  for (const seed of [base64Seed.slice(0, -1), keySeed, "admin.example.test", "dotted"]) {
    assert.ok(!result.stdout.includes(seed), seed);
  }
});

test("ploi api prints only the status of a .env write, and never echoes malformed --data", async () => {
  const fixture = await createFixtureSite();
  const seed = "patch-seed-0123456789";
  const written = await fixture.run(
    [
      "ploi",
      "api",
      "environment.update-env-from-site",
      "--data",
      JSON.stringify({ content: `GQ_TELEMETRY_PRIVATE_KEY=${seed}` }),
      "--yes",
    ],
    { env: PLOI_TOKEN, fetch: recordingFetch(() => ({ message: `saved ${seed}` })) },
  );
  assert.equal(written.code, 0, written.stderr);
  assert.deepEqual(JSON.parse(written.stdout), {
    operation: "environment.update-env-from-site",
    status: "updated",
  });

  const malformed = await fixture.run(
    ["ploi", "api", "environment.update-env-from-site", "--data", `{"content":"${seed}`, "--yes"],
    { env: PLOI_TOKEN, fetch: recordingFetch() },
  );
  assert.equal(malformed.code, 1);
  assert.match(malformed.stderr, /--data isn't valid JSON\./u);
  assert.ok(!malformed.stderr.includes(seed) && !malformed.stdout.includes(seed));
});

test("ploi api never prints a name that could be a secret, nor a number value", async () => {
  const fixture = await createFixtureSite();
  const jwt = "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJzaXRlIn0.Q2xpZW50U2VjcmV0X3NpZ25hdHVyZQ";
  const hex = "a3f9c2e17b4d8e60";
  const upper = "QUJDREVGR0hJSks";
  const underscored = "QUJD_REVGR0hJSktMTU5PUFFSU1RVVldYWVo";
  const result = await printedEnv(fixture, {
    content: [`${jwt}=`, `${hex}=`, `${upper}=`, `${underscored}abc=`, "WP_HOME=x", "DEBUG=1"].join(
      "\n",
    ),
    [jwt]: "x",
    count: 1234567890123,
  });
  for (const secret of [jwt, hex, upper, underscored, "1234567890"]) {
    assert.ok(!result.stdout.includes(secret), secret);
  }
  assertSummaryOnly(result);
});

// --- Round 5: no .env content at all -------------------------------------------

test("ploi api prints only a fixed summary of a .env, even for a name built from a seed", async () => {
  const fixture = await createFixtureSite();
  const seed = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2";
  const result = await printedEnv(fixture, { content: `NOTES_${seed}==\nWP_HOME=x\n` });
  assert.ok(!result.stdout.includes(seed));
  assertSummaryOnly(result);
});

test("ploi api refuses --all and --query for .env operations, before any request", async () => {
  const fixture = await createFixtureSite();
  const seed = "query-seed-0123456789";
  for (const extra of [["--all"], ["--query", `content=${seed}`]]) {
    const fetch = recordingFetch(() =>
      json(
        {
          message: `bad ${seed}`,
          links: { next: `https://ploi.io/api/servers/12/sites/34/env?page=2&s=${seed}` },
        },
        422,
      ),
    );
    const result = await fixture.run(["ploi", "api", "environment.get-env-from-site", ...extra], {
      env: PLOI_TOKEN,
      fetch,
    });
    assert.equal(result.code, 1, extra.join(" "));
    assert.match(result.stderr, /environment\.\* operations take no --all or --query/u);
    assert.equal(fetch.requests.length, 0);
    assert.ok(!result.stderr.includes(seed) && !result.stdout.includes(seed));
  }
});

test("ploi api --dry-run of a .env operation shows the method and path only", async () => {
  const fixture = await createFixtureSite();
  const seed = "dry-run-seed-0123456789";
  const result = await fixture.run(
    [
      "ploi",
      "api",
      "environment.update-env-from-site",
      "--data",
      JSON.stringify({ content: `X=${seed}` }),
      "--dry-run",
    ],
    { env: PLOI_TOKEN },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    operation: "environment.update-env-from-site",
    method: "PATCH",
    path: "/api/servers/12/sites/34/env",
  });
});

test("ploi api --all never follows a page link into a site's .env", async () => {
  const fixture = await createFixtureSite();
  const seed = "paged-seed-0123456789";
  for (const next of [
    "https://ploi.io/api/servers/12/sites/34/env",
    "https://ploi.io/api/servers/12/sites/34/env/?x=1",
  ]) {
    const fetch = recordingFetch(({ url }) =>
      new URL(url).pathname.includes("/env")
        ? json({ message: seed, data: [seed] }, 422)
        : { data: [{ id: 1 }], links: { next } },
    );
    const result = await fixture.run(["ploi", "api", "servers.list-servers", "--all"], {
      env: PLOI_TOKEN,
      fetch,
    });
    assert.equal(result.code, 1, next);
    assert.match(result.stderr, /won't follow a page link to a site's \.env/u);
    assert.ok(!fetch.requests.some(({ url }) => new URL(url).pathname.includes("/env")), next);
    assert.ok(!result.stdout.includes(seed) && !result.stderr.includes(seed));
  }
});

test("ploi api never follows a redirect, so a page can't be redirected to a site's .env", async () => {
  const fixture = await createFixtureSite();
  const seed = "redirected-seed-0123456789";
  const followed = [];
  // fetch as Node runs it: it follows a redirect unless told not to.
  const fetch = async (url, init = {}) => {
    if (new URL(url).searchParams.get("page") !== "2") {
      return json({ data: [{ id: 1 }], links: { next: "https://ploi.io/api/servers?page=2" } });
    }
    if (init.redirect === "error") throw new TypeError("fetch failed: unexpected redirect");
    followed.push(url);
    return json({ message: `bad ${seed}` }, 422);
  };

  const result = await fixture.run(["ploi", "api", "servers.list-servers", "--all"], {
    env: PLOI_TOKEN,
    fetch,
  });

  assert.equal(result.code, 1);
  assert.deepEqual(followed, [], "the redirect isn't followed");
  assert.match(result.stderr, /a redirect, which gq never follows/u);
  assert.ok(!result.stderr.includes(seed) && !result.stdout.includes(seed));
});
