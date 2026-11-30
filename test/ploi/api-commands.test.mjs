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
  assert.equal(
    JSON.parse(result.stdout).content,
    [
      "WP_HOME='https://admin.example.test'",
      "GQ_TELEMETRY_PRIVATE_KEY=[redacted]",
      "DB_PASSWORD=[redacted]",
      "AUTH_SALT=[redacted]",
      "GQ_TELEMETRY_SITE_ID='fixture'",
      "",
    ].join("\n"),
  );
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
  assert.match(read.stdout, /WP_HOME='https:\/\/admin\.example\.test'/u);
  assert.match(read.stdout, /GQ_TELEMETRY_SITE_ID='fixture'/u);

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
  assert.match(write.stderr, /GQ_TELEMETRY_PRIVATE_KEY=\[redacted\]/u);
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
  assert.match(result.stdout, /EMPTY=\\nGQ_TELEMETRY_PRIVATE_KEY=\[redacted\]/u);
});
