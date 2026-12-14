// `gq site check` at the run() seam: whether a new content Site's resilience
// guarantee holds. One in-memory world stands in for every part behind a
// recording fetch: the CMS's GraphQL endpoint (installed or not, WPGraphQL
// active or not, its schema with or without the GETQUICK fields), the
// deployed Frontend (its signed check, refresh token, store and homepage),
// Ploi (the CMS's .env and crontabs), the media bucket, its public domain and
// the CMS's REST media endpoint. Nothing here reaches the network.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";

import {
  consentQuery,
  LANGUAGES_QUERY,
  SCHEMA_QUERY,
  schemaQuery,
} from "../../src/site/readiness.mjs";
import {
  answerBackups,
  BACKUPS_BUCKET,
  BACKUPS_OPS,
  BACKUPS_SECRETS,
  backupObjects,
} from "../support/backups-bucket.mjs";
import { createFixtureSite, recordingExec, recordingFetch } from "../support/fixture-site.mjs";
import { otherSitesCrontabs, ploiPage } from "../support/ploi-pages.mjs";
import { EDGE_CHECK_TOKEN, securityResponse, securityState } from "../support/security-world.mjs";
import {
  CHECKOUT_FILES,
  cleanIntegrity,
  composerAudit,
  ploiScripts,
} from "../support/security-checks.mjs";

const OPS = Object.freeze({
  schemaVersion: 1,
  project: "fixture",
  variant: "content",
  domains: { admin: "admin.example.test", frontend: "www.example.test" },
  ploi: { serverId: "12", siteId: "34", systemUser: "fixture", database: "fixture_db" },
  ...BACKUPS_OPS,
  media: { bucket: "fixture-media", domain: "media.example.test" },
  cloudflare: { accountId: "account-1", zoneId: "zone-1", zoneName: "example.test" },
  wordpress: { plugins: ["gq-design", "wp-graphql", "wpgraphql-blocks", "s3-uploads"] },
});

const SECRETS = Object.freeze({
  PLOI_API_TOKEN: "ploi-secret-token",
  S3_UPLOADS_KEY: "media-key-id",
  S3_UPLOADS_SECRET: "media-secret-value",
  CMS_CHECK_USER: "media-check",
  CMS_CHECK_APP_PASSWORD: "abcd efgh ijkl mnop",
  FRONTEND_REFRESH_TOKEN: "fixture-refresh-token-0123456789abcdef0123",
  PUBLICATION_EVENT_SECRET: "fixture-event-signing-key-0123456789abcdef",
  ...BACKUPS_SECRETS,
  CLOUDFLARE_EDGE_CHECK_API_TOKEN: EDGE_CHECK_TOKEN,
});

const CRONTAB = Object.freeze({
  user: "fixture",
  frequency: "* * * * *",
  command:
    'cd /home/fixture/admin.example.test/apps/cms && PATH="/usr/local/bin:$PATH" wp gq-events retry-due --quiet',
});

// The crontab that runs WordPress's due scheduled events (ADR 0022).
const WP_CRON_CRONTAB = Object.freeze({
  user: "fixture",
  frequency: "* * * * *",
  command:
    'cd /home/fixture/admin.example.test/apps/cms && PATH="/usr/local/bin:$PATH" flock -n /home/fixture/.gq-wp-cron-admin.example.test.lock wp cron event run --due-now --quiet',
});

const PREPARED = Object.freeze({
  home: "published",
  chrome: "published",
  design: "published",
  entries: { published: 3, moved: 1 },
  withdrawals: 0,
  failedEvents: 0,
});

// The CMS's WordPress keys and salts, as gq ploi provision generates them:
// random, 64 characters each (only names and lengths are ever reported).
const WP_SALTS = Object.freeze(
  Object.fromEntries(
    [
      "AUTH_KEY",
      "SECURE_AUTH_KEY",
      "LOGGED_IN_KEY",
      "NONCE_KEY",
      "AUTH_SALT",
      "SECURE_AUTH_SALT",
      "LOGGED_IN_SALT",
      "NONCE_SALT",
    ].map((name, index) => [name, `salt${index}-${"0123456789abcdef".repeat(4)}`.slice(0, 64)]),
  ),
);

// What `gq ploi provision`, `gq ploi media`, `gq ploi fonts` and `gq ploi events` leave in the
// Ploi site's .env.
const CMS_ENV = [
  "DB_NAME='fixture'",
  "DB_USER='fixture'",
  "DB_PASSWORD='fixture-db-password-value'",
  "WP_HOME='https://admin.example.test'",
  "GETQUICK_FRONTEND_URL='https://www.example.test'",
  `PUBLICATION_EVENT_SECRET='${SECRETS.PUBLICATION_EVENT_SECRET}'`,
  "S3_UPLOADS_BUCKET='fixture-media'",
  "S3_UPLOADS_KEY='media-key-id'",
  "S3_UPLOADS_SECRET='media-secret-value'",
  "S3_UPLOADS_ENDPOINT='https://account-1.r2.cloudflarestorage.com'",
  "S3_UPLOADS_BUCKET_URL='https://media.example.test'",
  "GETQUICK_GOOGLE_FONTS_API_KEY='google-fonts-key-value'",
  ...Object.entries(WP_SALTS).map(([name, value]) => `${name}='${value}'`),
];

// GQ Config's public Legal Contract for one language (LEGAL-1): its
// controller, the roles with a public value, and the required ones without.
function legalContract({ fallback = false, missingRequired = [], controller = {} } = {}) {
  return {
    controller: { name: "Fixture, Lda.", privacyEmail: "privacy@example.test", ...controller },
    roles: ["privacy_policy", "cookie_policy"]
      .filter((role) => !missingRequired.includes(role))
      .map((role) => ({ role, isFallback: fallback })),
    missingRequired,
  };
}

/** A Site that is ready unless `overrides` say otherwise. */
function world(overrides = {}) {
  const state = {
    cms: "ready", // "down", "not-installed", "no-graphql", "ready"
    schemaQuery: SCHEMA_QUERY,
    graphqlPath: "/wp/graphql",
    schemaErrors: [],
    // A bilingual Site's: Polylang's languages, as GQ Polylang for WPGraphQL
    // lists them (null: it isn't active), and each other language's homepage.
    cmsLanguages: null,
    languageHomeStatus: {},
    eventKey: SECRETS.PUBLICATION_EVENT_SECRET, // the Worker's; null when unbound
    refreshToken: SECRETS.FRONTEND_REFRESH_TOKEN, // the Worker's; null when unbound
    frontendDown: false,
    // A Frontend behind Cloudflare Access: the service token it admits
    // ({ id, secret }), with /gq/* bypassed; null when Access is off.
    frontendAccess: null,
    store: PREPARED,
    reconciliation: {
      running: false,
      startedAt: Date.now() - 50_000,
      finishedAt: Date.now() - 49_000,
      reconciledAt: Date.now() - 50_000,
      outcome: "reconciled",
      checked: 4,
      changed: 0,
      pending: 0,
      failed: 0,
    },
    homeStatus: 200,
    homeHeaders: { "cache-control": "no-cache" },
    homeHtml: "<main><h1>Welcome</h1></main>",
    // GQ Config's GA4 toggle and Legal Contract, per language slug (null:
    // a GQ Config without the Legal Contract).
    consentQuery: consentQuery(),
    analytics: { enabled: false, measurementId: null },
    legal: { pt: legalContract(), en: legalContract() },
    cmsEnv: `${CMS_ENV.join("\n")}\n`,
    crontabs: [
      { id: 1, ...CRONTAB },
      { id: 2, ...WP_CRON_CRONTAB },
    ],
    bucket: new Map(),
    attachments: new Map(),
    nextId: 100,
    alerts: [],
    webhookStatus: 204,
    // The backups bucket: a fresh backup and a recent passed restore test.
    backups: backupObjects({ database: "fixture_db" }),
    ...securityState({ host: "admin.example.test", database: "fixture" }),
    // The integrity script's report (null: it prints none), the scripts
    // sent, and composer audit's advisories by package.
    integrity: cleanIntegrity(),
    scripts: [],
    advisories: {},
    ...overrides,
  };
  const scripts = ploiScripts(state, { project: "fixture" });

  const fetch = recordingFetch((request) => {
    const { method, url, headers, body } = request;
    const security = securityResponse(state, request, { zone: "zone-1" });
    if (security !== undefined) return security;
    const { hostname, pathname, search } = new URL(url);
    if (hostname === "admin.example.test") {
      if (state.cms === "down") throw new TypeError("fetch failed");
      if (state.cms === "not-installed") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://admin.example.test/wp/wp-admin/install.php" },
        });
      }
      if (pathname === state.graphqlPath) {
        if (state.cms === "no-graphql") {
          return new Response("<html>Page not found</html>", { status: 404 });
        }
        const { query } = JSON.parse(body);
        if (query === "{ __typename }") return { data: { __typename: "RootQuery" } };
        if (query === LANGUAGES_QUERY) {
          return state.cmsLanguages
            ? { data: { languages: state.cmsLanguages.map((slug) => ({ slug })) } }
            : { errors: [{ message: 'Cannot query field "languages" on type "RootQuery".' }] };
        }
        if (query === state.consentQuery) {
          if (!state.legal) {
            return {
              errors: [{ message: 'Cannot query field "getquickLegal" on type "RootQuery".' }],
            };
          }
          const [first = "pt", ...others] = state.cmsLanguages ?? ["pt"];
          return {
            data: {
              googleAnalytics: state.analytics,
              legal: state.legal[first],
              ...Object.fromEntries(
                others.map((slug) => [`legal_${slug.toUpperCase()}`, state.legal[slug]]),
              ),
            },
          };
        }
        assert.equal(query, state.schemaQuery);
        return state.schemaErrors.length > 0
          ? { errors: state.schemaErrors.map((message) => ({ message })) }
          : { data: {} };
      }
      const expected = `Basic ${btoa(`${SECRETS.CMS_CHECK_USER}:${SECRETS.CMS_CHECK_APP_PASSWORD}`)}`;
      if (pathname.startsWith("/wp-json/") && headers.Authorization !== expected) {
        return new Response(JSON.stringify({ code: "rest_not_logged_in" }), { status: 401 });
      }
      if (method === "POST" && pathname === "/wp-json/wp/v2/media") {
        const id = state.nextId++;
        const path = `uploads/2026/10/${/filename="([^"]+)"/u.exec(headers["Content-Disposition"])[1]}`;
        state.bucket.set(path, body);
        state.attachments.set(id, path);
        return new Response(
          JSON.stringify({ id, source_url: `https://media.example.test/${path}` }),
          { status: 201 },
        );
      }
      const deleted = /^\/wp-json\/wp\/v2\/media\/(\d+)$/u.exec(pathname);
      if (method === "DELETE" && deleted && search === "?force=true") {
        state.bucket.delete(state.attachments.get(Number(deleted[1])));
        return { deleted: true };
      }
    }
    if (hostname === "www.example.test") {
      if (state.frontendDown) throw new TypeError("fetch failed");
      if (
        state.frontendAccess &&
        !pathname.startsWith("/gq/") &&
        (headers["CF-Access-Client-Id"] !== state.frontendAccess.id ||
          headers["CF-Access-Client-Secret"] !== state.frontendAccess.secret)
      ) {
        return new Response(null, {
          status: 302,
          headers: {
            location: `https://team.cloudflareaccess.com/cdn-cgi/access/login/www.example.test?redirect_url=${encodeURIComponent(pathname)}`,
          },
        });
      }
      if (method === "POST" && pathname === "/gq/events") {
        if (!state.eventKey) {
          return new Response(
            JSON.stringify({
              error:
                "Events are disabled: this Frontend has no event secret of 32 characters or more bound.",
            }),
            { status: 403 },
          );
        }
        const timestamp = headers["GQ-Event-Timestamp"];
        const signature = createHmac("sha256", state.eventKey)
          .update(`${timestamp}.${body}`)
          .digest("hex");
        if (headers["GQ-Event-Signature"] !== `v1=${signature}`) {
          return new Response(JSON.stringify({ error: "An event needs a current signature." }), {
            status: 401,
          });
        }
        const event = JSON.parse(body);
        assert.equal(event.action, "check");
        return {
          status: "checked",
          site: event.site,
          reconciliation: state.reconciliation,
          ...(state.store === undefined ? {} : { store: state.store }),
        };
      }
      if (method === "POST" && pathname === "/gq/refresh") {
        if (!state.refreshToken) return new Response("{}", { status: 403 });
        if (headers.Authorization !== `Bearer ${state.refreshToken}`) {
          return new Response("{}", { status: 401 });
        }
        assert.deepEqual(JSON.parse(body), { uris: [] }, "the probe refreshes nothing");
        return new Response(JSON.stringify({ error: "uris must list 1 to 100 paths." }), {
          status: 400,
        });
      }
      if (method === "GET" && pathname === "/") {
        return new Response(state.homeHtml, {
          status: state.homeStatus,
          headers: { "content-type": "text/html", ...state.homeHeaders },
        });
      }
      const language = /^\/([a-z-]+)\/$/u.exec(pathname)?.[1];
      if (method === "GET" && language && state.cmsLanguages?.includes(language)) {
        return new Response("<main><h1>Welcome</h1></main>", {
          status: state.languageHomeStatus[language] ?? 200,
          headers: { "content-type": "text/html", ...state.homeHeaders },
        });
      }
    }
    if (hostname === "ploi.io") {
      assert.equal(headers.Authorization, `Bearer ${SECRETS.PLOI_API_TOKEN}`);
      if (method === "GET" && pathname === "/api/servers/12/sites/34/env") {
        return { data: state.cmsEnv };
      }
      if (method === "GET" && pathname === "/api/servers/12/sites/34") {
        return { data: { system_user: "fixture", domain: "admin.example.test" } };
      }
      if (method === "GET" && pathname === "/api/servers/12/crontabs") {
        return ploiPage(url, state.crontabs);
      }
      const script = scripts({ method, pathname, body });
      if (script) return script;
    }
    if (hostname === "discord.com") {
      // The fleet's security webhook (gq site check --alert).
      state.alerts.push({ url, body: JSON.parse(body) });
      return new Response(null, { status: state.webhookStatus });
    }
    if (
      hostname === "account-1.r2.cloudflarestorage.com" &&
      pathname.startsWith(`/${BACKUPS_BUCKET}`)
    ) {
      return answerBackups({ method, url, headers, body }, state.backups);
    }
    if (hostname === "account-1.r2.cloudflarestorage.com") {
      if (!headers.authorization?.includes(`Credential=${SECRETS.S3_UPLOADS_KEY}/`)) {
        return new Response(null, { status: 403 });
      }
      const stored = state.bucket.get(
        decodeURIComponent(pathname.replace(/^\/fixture-media\//u, "")),
      );
      if (method === "HEAD") return new Response(null, { status: stored ? 200 : 404 });
      if (method === "GET") return new Response(stored ?? null, { status: stored ? 200 : 404 });
    }
    if (hostname === "media.example.test" && method === "OPTIONS") {
      // The bucket's public-read CORS rule (gq cloudflare media).
      return new Response(null, { status: 204, headers: { "access-control-allow-origin": "*" } });
    }
    if (hostname === "media.example.test") {
      const stored = state.bucket.get(decodeURIComponent(pathname.slice(1)));
      if (method === "HEAD" || !stored) return new Response(null, { status: 404 });
      return new Response(stored, { headers: { "content-type": "image/png" } });
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  });
  const exec = recordingExec((call) => composerAudit(state)(call) ?? {});
  return { fetch, exec, state };
}

async function check(overrides = {}, { env = SECRETS, argv = [], ops = OPS } = {}) {
  const fixture = await createFixtureSite({ ops, files: CHECKOUT_FILES });
  const { fetch, exec, state } = world(overrides);
  const result = await fixture.run(["site", "check", "--json", ...argv], { env, fetch, exec });
  const report = JSON.parse(result.stdout);
  const byName = Object.fromEntries(report.checks.map((entry) => [entry.name, entry]));
  return { ...result, report, byName, fetch, state };
}

const notReady = (report) =>
  report.checks.filter(({ status }) => status === "not-ready").map(({ name }) => name);

test("a provisioned, prepared and reconciled Site with independent media is ready", async () => {
  const { code, report, byName } = await check();

  assert.equal(code, 0, JSON.stringify(notReady(report)));
  assert.equal(report.status, "ready");
  assert.equal(report.scope, "production");
  for (const name of [
    "wordpress",
    "wpgraphql-schema",
    "frontend-events",
    "frontend-refresh",
    "publication-store",
    "homepage",
    "reconciliation",
    "delivery-delays",
    "cms-events",
    "legal-pages",
    "consent-runtime",
    "third-party-hosts",
    "upload",
    "wp-salts",
    "db-grants",
    "cms-proxied",
    "login-rate-limit",
  ]) {
    assert.equal(byName[name]?.status, "ok", `${name}: ${byName[name]?.detail}`);
  }
  assert.deepEqual(
    [...new Set(report.checks.map(({ area }) => area))],
    ["cms", "frontend", "delivery", "consent", "security", "media"],
  );
});

test("the report never shows a secret, and the text report groups the checks", async () => {
  const fixture = await createFixtureSite({ ops: OPS, files: CHECKOUT_FILES });
  const { fetch, exec } = world();

  const result = await fixture.run(["site", "check"], { env: SECRETS, fetch, exec });

  assert.equal(result.code, 0, result.stdout);
  for (const heading of [
    "CMS:",
    "Frontend:",
    "Event delivery:",
    "Consent and legal pages:",
    "Independent media:",
    "Security:",
  ]) {
    assert.ok(result.stdout.includes(`\n${heading}\n`), heading);
  }
  assert.match(result.stdout, /^Ready: published content is served from the publication store/mu);
  for (const value of [...Object.values(SECRETS), ...Object.values(WP_SALTS)]) {
    assert.ok(!result.stdout.includes(value), "a secret value is never printed");
  }
});

for (const graphqlPath of [undefined, "/wp/graphql", "/graphql"]) {
  test(`Access GraphQL credentials reach only CMS queries at ${graphqlPath ?? "the default /wp/graphql"}`, async () => {
    const access = {
      GQ_AUTH_GRAPHQL_CLIENT_ID: "access-read-id",
      GQ_AUTH_GRAPHQL_CLIENT_SECRET: "access-read-secret",
      GQ_AUTH_AUTOMATION_CLIENT_ID: "access-automation-id",
      GQ_AUTH_AUTOMATION_CLIENT_SECRET: "access-automation-secret",
    };
    const path = graphqlPath ?? "/wp/graphql";
    const { fetch, exec } = world({ graphqlPath: path });
    const fixture = await createFixtureSite({
      ops: { ...OPS, wordpress: { ...OPS.wordpress, ...(graphqlPath ? { graphqlPath } : {}) } },
      files: CHECKOUT_FILES,
    });
    const checked = await fixture.run(["site", "check", "--json"], {
      env: { ...SECRETS, ...access },
      fetch,
      exec,
    });
    assert.equal(checked.code, 0, checked.stderr);
    const queries = fetch.requests.filter(({ body }) => body?.includes('"query"'));
    assert.equal(queries.length, 3);
    assert.deepEqual(
      [...new Set(queries.map(({ url }) => url))],
      [`https://admin.example.test${path}`],
    );
    for (const request of fetch.requests) {
      const location = new URL(request.url);
      const service =
        location.origin === "https://admin.example.test"
          ? location.pathname === path
            ? "GRAPHQL"
            : "AUTOMATION"
          : null;
      assert.equal(
        request.headers["CF-Access-Client-Id"],
        service ? access[`GQ_AUTH_${service}_CLIENT_ID`] : undefined,
        request.url,
      );
      assert.equal(
        request.headers["CF-Access-Client-Secret"],
        service ? access[`GQ_AUTH_${service}_CLIENT_SECRET`] : undefined,
        request.url,
      );
    }
    for (const value of Object.values(access))
      assert.ok(!`${checked.stdout}${checked.stderr}`.includes(value));
  });
}

const FRONTEND_ACCESS = Object.freeze({
  GQ_FRONTEND_ACCESS_CLIENT_ID: "frontend-access-id",
  GQ_FRONTEND_ACCESS_CLIENT_SECRET: "frontend-access-secret",
});
const ADMITTED = Object.freeze({
  id: FRONTEND_ACCESS.GQ_FRONTEND_ACCESS_CLIENT_ID,
  secret: FRONTEND_ACCESS.GQ_FRONTEND_ACCESS_CLIENT_SECRET,
});

test("a Frontend behind Access is read with its service token, sent only to its pages", async () => {
  const { code, report, fetch, stdout, stderr } = await check(
    { frontendAccess: ADMITTED },
    { env: { ...SECRETS, ...FRONTEND_ACCESS } },
  );

  assert.equal(code, 0, stdout);
  assert.deepEqual(notReady(report), []);
  const credentialed = fetch.requests.filter(({ headers }) => headers["CF-Access-Client-Id"]);
  assert.deepEqual(
    credentialed.map(({ method, url }) => `${method} ${url}`),
    Array(3).fill("GET https://www.example.test/"),
    "the homepage check, the third-party-hosts read and the media check's homepage probe",
  );
  for (const request of fetch.requests) {
    const { hostname, pathname } = new URL(request.url);
    const page = hostname === "www.example.test" && !pathname.startsWith("/gq/");
    assert.equal(
      request.headers["CF-Access-Client-Id"],
      page ? ADMITTED.id : undefined,
      request.url,
    );
    assert.equal(
      request.headers["CF-Access-Client-Secret"],
      page ? ADMITTED.secret : undefined,
      request.url,
    );
  }
  for (const value of Object.values(FRONTEND_ACCESS)) {
    assert.ok(!`${stdout}${stderr}`.includes(value));
  }
});

test("without the token, a Frontend behind Access fails and says how to admit readiness", async () => {
  const { code, byName, report, fetch } = await check({ frontendAccess: ADMITTED });

  assert.equal(code, 1);
  assert.deepEqual(notReady(report), ["homepage", "third-party-hosts", "frontend"]);
  for (const name of ["homepage", "third-party-hosts", "frontend"]) {
    const { detail, action } = byName[name];
    assert.match(detail, /Cloudflare Access \(team\.cloudflareaccess\.com\)/u, name);
    assert.match(
      `${detail} ${action}`,
      /GQ_FRONTEND_ACCESS_CLIENT_ID and GQ_FRONTEND_ACCESS_CLIENT_SECRET/u,
      name,
    );
    assert.match(action, /service token admitted by a Service Auth policy/u, name);
  }
  assert.match(byName.homepage.detail, /^https:\/\/www\.example\.test\/ answers HTTP 302/u);
  assert.ok(fetch.requests.every(({ headers }) => !headers["CF-Access-Client-Id"]));
});

test("a token Access doesn't admit is named, never shown", async () => {
  const { code, byName, stdout } = await check(
    { frontendAccess: { id: "other-id", secret: "other-secret" } },
    { env: { ...SECRETS, ...FRONTEND_ACCESS } },
  );
  assert.equal(code, 1);
  assert.match(
    byName.homepage.detail,
    /refused the service token in GQ_FRONTEND_ACCESS_CLIENT_ID/u,
  );
  assert.match(byName.homepage.action, /Service Auth policy/u);
  for (const value of Object.values(FRONTEND_ACCESS)) assert.ok(!stdout.includes(value));
});

test("half a Frontend Access pair fails the Frontend's page checks by name only", async () => {
  const { code, byName, stdout, fetch } = await check(
    {},
    { env: { ...SECRETS, GQ_FRONTEND_ACCESS_CLIENT_SECRET: "private-half" } },
  );
  assert.equal(code, 1);
  assert.match(
    byName.homepage.detail,
    /GQ_FRONTEND_ACCESS_CLIENT_ID and GQ_FRONTEND_ACCESS_CLIENT_SECRET must be set together/u,
  );
  assert.equal(byName["third-party-hosts"].status, "not-ready");
  assert.equal(byName["frontend-events"].status, "ok", "/gq/* doesn't need the pair");
  assert.ok(!stdout.includes("private-half"));
  assert.ok(fetch.requests.every(({ headers }) => !headers["CF-Access-Client-Secret"]));
});

test("a CMS that is running without WordPress installed is not ready", async () => {
  const { code, byName } = await check({ cms: "not-installed" });

  assert.equal(code, 1);
  assert.equal(byName.wordpress.status, "not-ready");
  assert.match(byName.wordpress.detail, /WordPress isn't installed/u);
  assert.match(byName.wordpress.action, /wp-admin\/install\.php/u);
  assert.equal(byName["wpgraphql-schema"], undefined, "nothing else is asked of it");
});

test("WordPress without WPGraphQL active is not ready", async () => {
  const { code, byName } = await check({ cms: "no-graphql" });

  assert.equal(code, 1);
  assert.match(byName.wordpress.detail, /isn't a WPGraphQL endpoint \(HTTP 404\)/u);
  assert.match(byName.wordpress.action, /release the CMS/u);
});

test("a schema without the GETQUICK fields names what adds them", async () => {
  const { code, byName } = await check({
    schemaErrors: [
      'Cannot query field "designTokens" on type "RootQuery".',
      'Cannot query field "siteLogo" on type "GeneralSettings".',
      'Value "PRIMARY" does not exist in "MenuLocationEnum" enum.',
    ],
  });

  assert.equal(code, 1);
  const schema = byName["wpgraphql-schema"];
  assert.equal(schema.status, "not-ready");
  assert.match(schema.detail, /GETQUICK Design \(gq-design\)/u);
  assert.match(schema.detail, /getquick-theme/u);
  assert.doesNotMatch(schema.detail, /WPGraphQL Blocks/u);
  assert.match(schema.action, /10-theme\.sh activates getquick-theme/u);
});

test("an unreachable CMS is not ready, and the Frontend is still checked", async () => {
  const { code, byName } = await check({ cms: "down" });

  assert.equal(code, 1);
  assert.match(byName.wordpress.detail, /doesn't answer/u);
  assert.equal(byName["publication-store"].status, "ok");
});

test("a running Frontend whose store was never prepared is not ready", async () => {
  const { code, byName } = await check({
    store: { home: null, chrome: null, design: null, entries: {}, withdrawals: 0, failedEvents: 0 },
    reconciliation: null,
    homeStatus: 503,
  });

  assert.equal(code, 1);
  assert.equal(byName["frontend-events"].status, "ok", "the Worker answers");
  assert.match(byName["publication-store"].detail, /never prepared/u);
  assert.match(byName["publication-store"].action, /pnpm frontend:refresh/u);
  assert.match(byName.homepage.detail, /HTTP 503/u);
  assert.match(byName.reconciliation.detail, /never reconciled/u);
  assert.match(byName.reconciliation.action, /pnpm ploi:events/u);
});

test("a store this Frontend can't read, or can't serve, is not ready", async () => {
  const unreadable = await check({ store: null });
  assert.match(
    unreadable.byName["publication-store"].detail,
    /couldn't read its publication store/u,
  );

  const format = await check({ store: { ...PREPARED, design: "unusable" } });
  assert.match(format.byName["publication-store"].detail, /design presets in a format/u);

  const older = await check({ store: undefined });
  assert.match(older.byName["publication-store"].detail, /predates gq site check/u);
});

test("a Site whose scheduler stopped reconciling is not ready; a delayed delivery only warns", async () => {
  const stale = await check({
    reconciliation: {
      running: false,
      startedAt: Date.now() - 3_600_000,
      finishedAt: Date.now() - 3_599_000,
      reconciledAt: Date.now() - 3_600_000,
      outcome: "reconciled",
    },
  });
  assert.equal(stale.code, 1);
  assert.match(stale.byName.reconciliation.detail, /over 10 minutes ago/u);

  const delayed = await check({ store: { ...PREPARED, failedEvents: 2 } });
  assert.equal(delayed.code, 0);
  assert.equal(delayed.byName["delivery-delays"].status, "warn");
  assert.match(delayed.byName["delivery-delays"].action, /wp gq-events delays/u);
});

test("a Frontend with another event key, or none bound, is not ready", async () => {
  const other = await check({ eventKey: "another-sites-event-key-0123456789abcdef" });
  assert.equal(other.code, 1);
  assert.match(other.byName["frontend-events"].action, /redeploy the Frontend/u);
  assert.equal(other.byName["publication-store"].status, "skipped");

  const unbound = await check({ eventKey: null });
  assert.match(unbound.byName["frontend-events"].action, /pnpm frontend:secrets/u);
});

test("the refresh token is proven without refreshing anything", async () => {
  const ready = await check();
  const probes = ready.fetch.requests.filter(({ url }) => url.endsWith("/gq/refresh"));
  assert.equal(probes.length, 1);

  const unbound = await check({ refreshToken: null });
  assert.equal(unbound.code, 1);
  assert.match(unbound.byName["frontend-refresh"].detail, /no FRONTEND_REFRESH_TOKEN bound/u);

  const wrong = await check({ refreshToken: "another-token-0123456789abcdef0123456789" });
  assert.match(wrong.byName["frontend-refresh"].detail, /refuses Sigillo staging's/u);
});

test("a cache in front of the Frontend is not ready: it could outlive a withdrawal", async () => {
  const { code, byName } = await check({
    homeHeaders: { "cache-control": "public, max-age=3600", "cf-cache-status": "HIT" },
  });

  assert.equal(code, 1);
  assert.match(byName.homepage.detail, /from Cloudflare's cache/u);
});

test("a CMS without the event key or the retry crontab is not ready", async () => {
  const { code, byName } = await check({
    cmsEnv: `${CMS_ENV.filter((line) => !line.startsWith("PUBLICATION_EVENT_SECRET")).join("\n")}\n`,
    crontabs: [],
  });

  assert.equal(code, 1);
  assert.match(byName["cms-events"].detail, /missing or different PUBLICATION_EVENT_SECRET/u);
  assert.match(byName["cms-events"].detail, /no crontab running .*wp gq-events retry-due/u);
  assert.match(byName["cms-events"].action, /pnpm ploi:events/u);
});

test("a CMS's crontabs count past Ploi's first page of a shared server's crontabs", async () => {
  // 18 other Sites' crontabs first: this Site's land on page 2 of Ploi's
  // default 15 a page (#219).
  const { byName } = await check({
    crontabs: [...otherSitesCrontabs(18), { id: 1, ...CRONTAB }, { id: 2, ...WP_CRON_CRONTAB }],
  });

  assert.equal(byName["cms-events"].status, "ok", byName["cms-events"].detail);
  assert.equal(byName["cms-cron"].status, "ok", byName["cms-cron"].detail);
});

test("a CMS whose server doesn't run WordPress's scheduled events is not ready", async () => {
  const { code, byName } = await check({ crontabs: [{ id: 1, ...CRONTAB }] });

  assert.equal(code, 1);
  assert.equal(byName["cms-cron"].area, "cms");
  assert.equal(byName["cms-cron"].status, "not-ready");
  assert.match(byName["cms-cron"].detail, /no crontab running .*wp cron event run --due-now/u);
  assert.match(byName["cms-cron"].detail, /scheduled posts never publish/u);
  assert.match(byName["cms-cron"].action, /pnpm ploi:provision/u);
  assert.equal(byName["cms-events"].status, "ok");

  const slow = await check({
    crontabs: [
      { id: 1, ...CRONTAB },
      { id: 2, ...WP_CRON_CRONTAB, frequency: "*/5 * * * *" },
    ],
  });
  assert.equal(slow.code, 1);
  assert.match(slow.byName["cms-cron"].detail, /WP-Cron crontab runs at "\*\/5 \* \* \* \*"/u);
});

// --- consent and legal pages (CONSENT-1, LEGAL-1; ADR 0019) ------------------

const RUNTIME_HEAD = (services) =>
  `<script type="application/json" id="gq-consent-config">${JSON.stringify({
    configuration: { schemaVersion: 1, services, categories: [], measurementId: null },
    language: "pt",
  })}</script>`;

test("GA4 switched on in GQ Config without the consent Runtime is not ready", async () => {
  const { code, byName } = await check({
    analytics: { enabled: true, measurementId: "G-FIXTURE1" },
  });

  assert.equal(code, 1);
  assert.equal(byName["consent-runtime"].status, "not-ready");
  assert.match(byName["consent-runtime"].detail, /GA4 \(GQ Config's analytics toggle\) is on/u);
  assert.match(byName["consent-runtime"].detail, /no consent Runtime/u);
  assert.match(byName["consent-runtime"].action, /docs\/guides\/consent\.md/u);
});

test("GA4 behind the consent Runtime is ready, and the Runtime's services are named", async () => {
  const { code, byName } = await check({
    analytics: { enabled: true, measurementId: "G-FIXTURE1" },
    homeHtml: `<html><head>${RUNTIME_HEAD(["consent", "ga4", "youtube"])}</head><body></body></html>`,
  });

  assert.equal(code, 0, byName["consent-runtime"].detail);
  assert.equal(byName["consent-runtime"].status, "ok");
  assert.match(byName["consent-runtime"].detail, /consent, ga4, youtube/u);
});

test("a toggle without a measurement ID is off: no Runtime is needed", async () => {
  const { byName } = await check({ analytics: { enabled: true, measurementId: null } });
  assert.equal(byName["consent-runtime"].status, "ok");
});

test("an unknown third-party host on a public page is not ready; the Site's own hosts are", async () => {
  const { code, byName } = await check({
    homeHtml: [
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">',
      '<img src="https://media.example.test/uploads/hero.jpg" srcset="/a.jpg 1x, https://media.example.test/b.jpg 2x">',
      '<a href="https://elsewhere.example/">a link loads nothing</a>',
      '<div data-src="https://lazy.example/x.js"></div>',
      '<iframe src="https://www.youtube.com/embed/abc"></iframe>',
      // The consent Runtime's placeholder for an embed it blocked.
      '<div class="gq-consent-blocked" data-gq-consent-blocked="tracker.example" data-gq-tag="iframe" role="note"><p>Blocked</p></div>',
      '<!-- <script src="https://commented.example/x.js"></script> -->',
    ].join("\n"),
  });

  assert.equal(code, 1);
  const hosts = byName["third-party-hosts"];
  assert.equal(hosts.status, "not-ready");
  assert.match(hosts.detail, /fonts\.googleapis\.com/u);
  assert.match(hosts.detail, /www\.youtube\.com/u);
  assert.match(
    hosts.detail,
    /tracker\.example \(blocked by the consent Runtime: unknown or inactive\)/u,
  );
  for (const host of [
    "media.example.test",
    "elsewhere.example",
    "lazy.example",
    "commented.example",
  ]) {
    assert.doesNotMatch(hosts.detail, new RegExp(host.replaceAll(".", "\\."), "u"), host);
  }
});

test("a missing required legal role or an incomplete controller is not ready", async () => {
  const missing = await check({
    legal: { pt: legalContract({ missingRequired: ["cookie_policy"] }) },
  });
  assert.equal(missing.code, 1);
  assert.equal(missing.byName["legal-pages"].status, "not-ready");
  assert.match(missing.byName["legal-pages"].detail, /missing_required: cookie_policy/u);
  assert.match(missing.byName["legal-pages"].action, /GETQUICK → Legal/u);

  const controller = await check({
    legal: { pt: legalContract({ controller: { privacyEmail: "" } }) },
  });
  assert.equal(controller.code, 1);
  assert.match(controller.byName["legal-pages"].detail, /controller_incomplete/u);
});

test("GQ Config without the Legal Contract is not ready, and says which release adds it", async () => {
  const { code, byName } = await check({ legal: null });

  assert.equal(code, 1);
  assert.equal(byName["legal-pages"].status, "not-ready");
  assert.match(byName["legal-pages"].detail, /no Legal Contract/u);
  assert.match(byName["legal-pages"].action, /getquick\/gq-config 0\.4\.3/u);
});

test("a CMS whose .env lacks Sigillo's consent read token is not ready", async () => {
  const token = "fixture-consent-read-token-0123456789abcdef";
  const { code, byName } = await check({}, { env: { ...SECRETS, CONSENT_READ_TOKEN: token } });

  assert.equal(code, 1);
  assert.match(byName["cms-events"].detail, /missing or different GETQUICK_CONSENT_READ_TOKEN/u);
  assert.ok(!JSON.stringify(byName).includes(token));
});

test("independent media isn't taken on trust: without the upload probe the Site is not ready", async () => {
  const env = Object.fromEntries(
    Object.entries(SECRETS).filter(([name]) => !name.startsWith("CMS_CHECK_")),
  );

  const { code, byName, state } = await check({}, { env });

  assert.equal(code, 1);
  assert.equal(byName.upload.status, "not-ready");
  assert.equal(state.attachments.size, 0);
});

test("without the Sigillo secrets every credentialed check says how to run it", async () => {
  const { code, byName } = await check({}, { env: {} });

  assert.equal(code, 1);
  for (const name of ["frontend-events", "frontend-refresh", "cms-events"]) {
    assert.match(byName[name].action, /gq sigillo run staging \(pnpm site:check\)/u, name);
  }
});

// A bilingual Site: Portuguese by default, English under /en/.
const BILINGUAL = Object.freeze({
  ...OPS,
  wordpress: {
    ...OPS.wordpress,
    plugins: [...OPS.wordpress.plugins, "polylang-pro", "gq-polylang-graphql"],
    locale: "pt_PT_ao90",
    languages: [{ locale: "en_US", slug: "en" }],
  },
});

const LANGUAGES = [
  { locale: "pt_PT_ao90", slug: "pt", code: "PT", home: "/", isDefault: true },
  { locale: "en_US", slug: "en", code: "EN", home: "/en/", isDefault: false },
];

/** A bilingual Site that is ready unless `overrides` say otherwise. */
const checkBilingual = (overrides = {}, options = {}) =>
  check(
    {
      cmsLanguages: ["pt", "en"],
      schemaQuery: schemaQuery(LANGUAGES),
      consentQuery: consentQuery(LANGUAGES),
      store: { ...PREPARED, languages: { en: { home: "published", chrome: "published" } } },
      ...overrides,
    },
    { ops: BILINGUAL, ...options },
  );

test("a bilingual Frontend behind Access sends the token to every language's homepage", async () => {
  const { code, report, fetch } = await checkBilingual(
    { frontendAccess: ADMITTED },
    { env: { ...SECRETS, ...FRONTEND_ACCESS } },
  );
  assert.equal(code, 0, JSON.stringify(notReady(report)));
  const pages = fetch.requests
    .filter(({ headers }) => headers["CF-Access-Client-Id"] === ADMITTED.id)
    .map(({ url }) => new URL(url).pathname);
  assert.deepEqual([...new Set(pages)].sort(), ["/", "/en/"]);
  assert.equal(report.checks.find(({ name }) => name === "homepage-en").status, "ok");
});

test("a bilingual Site is ready when every language's front page, chrome and homepage are served", async () => {
  const { code, report, byName, fetch } = await checkBilingual();

  assert.equal(code, 0, JSON.stringify(notReady(report)));
  for (const name of [
    "languages",
    "wpgraphql-schema",
    "publication-store",
    "homepage",
    "homepage-en",
  ]) {
    assert.equal(byName[name]?.status, "ok", `${name}: ${byName[name]?.detail}`);
  }
  assert.match(
    byName.languages.detail,
    /Polylang has every language gq\.ops\.json declares: pt, en/u,
  );
  assert.match(byName["publication-store"].detail, /en: front page \(published\), site chrome/u);
  assert.match(byName["homepage-en"].detail, /https:\/\/www\.example\.test\/en\/ serves/u);
  // The CMS probe validates each language's front page, title and menu.
  const schema = schemaQuery(LANGUAGES);
  assert.match(schema, /nodeByUri\(uri: "\/en\/"\) @skip\(if: true\)/u);
  assert.match(schema, /language\(code: EN\) @skip\(if: true\) \{\s+title\s+description/u);
  assert.match(
    schema,
    /menuItems\(where: \{ location: PRIMARY, language: EN \}, first: 100\) @skip/u,
  );
  assert.match(schema, /language: ALL/u);
  assert.ok(
    fetch.requests.some(
      ({ body }) => body?.includes("GqSiteCheck") && body.includes("language(code: EN)"),
    ),
  );
});

test("an untranslated legal page only warns, naming its role and language", async () => {
  const { code, byName, fetch } = await checkBilingual({
    legal: { pt: legalContract(), en: legalContract({ fallback: true }) },
  });

  assert.equal(code, 0, byName["legal-pages"].detail);
  assert.equal(byName["legal-pages"].status, "warn");
  assert.match(
    byName["legal-pages"].detail,
    /missing_translation: privacy_policy \(en\), cookie_policy \(en\)/u,
  );
  assert.ok(fetch.requests.some(({ body }) => body?.includes('getquickLegal(language: \\"en\\")')));
});

test("a missing English home fails readiness and names it", async () => {
  const { code, byName } = await checkBilingual({
    store: { ...PREPARED, languages: { en: { home: null, chrome: "published" } } },
    languageHomeStatus: { en: 404 },
  });

  assert.equal(code, 1);
  assert.equal(byName["publication-store"].status, "not-ready");
  assert.match(byName["publication-store"].detail, /the store holds no en front page/u);
  assert.match(byName["publication-store"].action, /pnpm frontend:refresh/u);
});

test("a bilingual Site whose CMS publishes no English front page is not ready", async () => {
  const { code, byName } = await checkBilingual({
    store: { ...PREPARED, languages: { en: { home: "missing", chrome: "published" } } },
    languageHomeStatus: { en: 404 },
  });

  assert.equal(code, 1);
  assert.equal(byName["publication-store"].status, "not-ready");
  assert.match(byName["publication-store"].detail, /WordPress has no published en front page/u);
  assert.match(byName["publication-store"].action, /translate the front page into en/u);
  assert.equal(byName["homepage-en"].status, "not-ready");
  assert.match(
    byName["homepage-en"].detail,
    /\/en\/ is a 404: WordPress confirms no en front page/u,
  );
});

test("a bilingual Site without a published default front page is not ready either", async () => {
  const { code, byName } = await checkBilingual({
    store: {
      ...PREPARED,
      home: "missing",
      languages: { en: { home: "published", chrome: "published" } },
    },
    homeStatus: 404,
  });

  assert.equal(code, 1);
  assert.equal(byName["publication-store"].status, "not-ready");
  assert.equal(byName.homepage.status, "not-ready");
});

test("an English homepage that isn't served is not ready", async () => {
  const { code, byName } = await checkBilingual({ languageHomeStatus: { en: 503 } });

  assert.equal(code, 1);
  assert.equal(byName.homepage.status, "ok");
  assert.equal(byName["homepage-en"].status, "not-ready");
  assert.match(byName["homepage-en"].detail, /\/en\/ answers HTTP 503/u);
});

test("a CMS without a declared language, or without GQ Polylang for WPGraphQL, is not ready", async () => {
  const missing = await checkBilingual({ cmsLanguages: ["pt"] });
  assert.equal(missing.code, 1);
  assert.equal(missing.byName.languages.status, "not-ready");
  assert.match(missing.byName.languages.detail, /Polylang has no en language/u);
  assert.match(missing.byName.languages.action, /release the CMS/u);

  const inactive = await checkBilingual({
    cmsLanguages: null,
    schemaErrors: ['Unknown type "LanguageCodeEnum".'],
  });
  assert.equal(inactive.code, 1);
  assert.match(inactive.byName.languages.detail, /GQ Polylang for WPGraphQL/u);
  assert.match(
    inactive.byName["wpgraphql-schema"].detail,
    /GQ Polylang for WPGraphQL \(gq-polylang-graphql\)/u,
  );
});

test("a Frontend that doesn't report each language's rows is not ready", async () => {
  const { code, byName } = await checkBilingual({ store: PREPARED });

  assert.equal(code, 1);
  assert.match(
    byName["publication-store"].detail,
    /doesn't report each language's front page and chrome/u,
  );
});

test("a monolingual Site asks the CMS for no languages and fetches only /", async () => {
  const { fetch } = await check();

  assert.ok(!fetch.requests.some(({ body }) => body?.includes("languages")));
  const pages = fetch.requests
    .filter(({ method, url }) => method === "GET" && url.startsWith("https://www.example.test"))
    .map(({ url }) => url);
  assert.deepEqual([...new Set(pages)], ["https://www.example.test/"]);
});

test("--url checks another Frontend origin", async () => {
  const { fetch } = await check({}, { argv: ["--url", "https://www.example.test"] });
  assert.ok(fetch.requests.some(({ url }) => url === "https://www.example.test/gq/events"));
});

// --- the local CMS -------------------------------------------------------------

function ddev(status) {
  return recordingExec(({ command, args }) => {
    if (command === "mkcert") return { code: 1 };
    if (command === "ddev" && args[0] === "describe") {
      return status ? { stdout: JSON.stringify({ raw: { status } }) } : { code: 1 };
    }
    return { code: 1, stderr: `unexpected ${command}` };
  });
}

async function checkLocal({
  status,
  cmsEnv,
  cms = "ready",
  schemaErrors = [],
  env = {},
  ops = OPS,
}) {
  const fixture = await createFixtureSite({
    ops,
    files: cmsEnv === undefined ? {} : { "apps/cms/.env": cmsEnv },
  });
  const local = recordingFetch(({ url, body }) => {
    assert.equal(url, "https://fixture-admin.ddev.site/wp/graphql");
    if (cms === "not-installed") {
      return new Response(null, {
        status: 302,
        headers: { location: "https://fixture-admin.ddev.site/wp/wp-admin/install.php" },
      });
    }
    const { query } = JSON.parse(body);
    if (query === "{ __typename }") return { data: { __typename: "RootQuery" } };
    return schemaErrors.length > 0
      ? { errors: schemaErrors.map((message) => ({ message })) }
      : { data: {} };
  });
  const result = await fixture.run(["site", "check", "--local", "--json"], {
    exec: ddev(status),
    env,
    fetch: local,
  });
  const report = JSON.parse(result.stdout);
  return {
    ...result,
    report,
    byName: Object.fromEntries(report.checks.map((entry) => [entry.name, entry])),
  };
}

const LOCAL_ENV = "WP_HOME='https://fixture-admin.ddev.site'\n";

test("--local: a CMS that was never started is not ready", async () => {
  const { code, byName } = await checkLocal({ status: null });

  assert.equal(code, 1);
  assert.match(byName.ddev.detail, /never started here/u);
  assert.match(byName.ddev.action, /pnpm cms:dev/u);
});

test("--local: DDEV running isn't a ready CMS until WordPress is installed with the GETQUICK schema", async () => {
  const installer = await checkLocal({
    status: "running",
    cmsEnv: LOCAL_ENV,
    cms: "not-installed",
  });
  assert.equal(installer.code, 1);
  assert.equal(installer.byName.ddev.status, "ok");
  assert.match(installer.byName.wordpress.detail, /WordPress isn't installed/u);

  const schema = await checkLocal({
    status: "running",
    cmsEnv: LOCAL_ENV,
    schemaErrors: ['Unknown argument "attributes" on field "blocks" of type "Page".'],
  });
  assert.equal(schema.code, 1);
  assert.match(schema.byName["wpgraphql-schema"].detail, /WPGraphQL Blocks/u);

  const ready = await checkLocal({ status: "running", cmsEnv: LOCAL_ENV });
  assert.equal(ready.code, 0, JSON.stringify(ready.report));
  assert.equal(ready.report.scope, "local");
});

test("--local keeps /wp/graphql despite a canonical production path and never sends production Access credentials", async () => {
  const checked = await checkLocal({
    ops: { ...OPS, wordpress: { ...OPS.wordpress, graphqlPath: "/graphql" } },
    status: "running",
    cmsEnv: LOCAL_ENV,
    env: {
      GQ_AUTH_GRAPHQL_CLIENT_ID: "production-read-id",
      GQ_AUTH_GRAPHQL_CLIENT_SECRET: "production-read-secret",
      GQ_AUTH_AUTOMATION_CLIENT_ID: "production-automation-id",
      GQ_AUTH_AUTOMATION_CLIENT_SECRET: "production-automation-secret",
    },
  });
  assert.equal(checked.code, 0);
  for (const request of checked.fetch.requests) {
    assert.equal(request.headers["CF-Access-Client-Id"], undefined);
    assert.equal(request.headers["CF-Access-Client-Secret"], undefined);
  }
});

test("--local and --url can't be combined", async () => {
  const fixture = await createFixtureSite({ ops: OPS });
  const result = await fixture.run(["site", "check", "--local", "--url", "https://x.example"]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Pick one/u);
});

// --- security ------------------------------------------------------------------

test("weak, placeholder or missing WordPress keys and salts fail by name and length only", async () => {
  const weak = { ...WP_SALTS, AUTH_KEY: "replace-me", NONCE_SALT: "short-salt-value" };
  delete weak.LOGGED_IN_KEY;
  const cmsEnv = `${[
    ...CMS_ENV.filter((line) => !Object.hasOwn(WP_SALTS, line.split("=")[0])),
    ...Object.entries(weak).map(([name, value]) => `${name}='${value}'`),
  ].join("\n")}\n`;
  const fixture = await createFixtureSite({ ops: OPS, files: CHECKOUT_FILES });
  const { fetch, exec } = world({ cmsEnv });

  const json = await fixture.run(["site", "check", "--json"], { env: SECRETS, fetch, exec });
  const salts = JSON.parse(json.stdout).checks.find(({ name }) => name === "wp-salts");
  assert.equal(json.code, 1);
  assert.equal(salts.area, "security");
  assert.equal(salts.status, "not-ready");
  assert.equal(
    salts.detail,
    "AUTH_KEY is still the template's placeholder; LOGGED_IN_KEY is missing; NONCE_SALT has 16 characters (values not shown)",
  );
  assert.match(salts.action, /32 or more characters/u);

  const again = world({ cmsEnv });
  const text = await fixture.run(["site", "check"], {
    env: SECRETS,
    fetch: again.fetch,
    exec: again.exec,
  });
  assert.match(text.stdout, /\nSecurity:\n {2}✗ wp-salts: AUTH_KEY is still/u);
  for (const value of Object.values(weak)) {
    assert.ok(!`${json.stdout}${text.stdout}${text.stderr}`.includes(value), value);
  }
});

test("without the Ploi token the keys and salts can't be checked, so the Site isn't ready", async () => {
  const env = { ...SECRETS };
  delete env.PLOI_API_TOKEN;
  const { code, byName } = await check({}, { env });

  assert.equal(code, 1);
  assert.equal(byName["wp-salts"].status, "not-ready");
  assert.match(byName["wp-salts"].detail, /can't be read without PLOI_API_TOKEN/u);
});

// --- scheduled database backups (gq-platform ADR 0017) -------------------------

test("a fresh backup and a recent passed restore test are ready, by age and size only", async () => {
  const { code, byName } = await check();

  assert.equal(code, 0);
  assert.equal(byName["db-backup"].area, "security");
  assert.match(
    byName["db-backup"].detail,
    /^the newest database backup is 3 h old \(0\.0 MB\), kept 30 days$/u,
  );
  assert.equal(byName["db-restore-test"].status, "ok");
  assert.match(
    byName["db-restore-test"].detail,
    /^the latest restore test passed 5 days ago \(db\//u,
  );
});

test("a stale or missing backup makes the Site not ready, saying what to run", async () => {
  const stale = await check({ backups: backupObjects({ database: "fixture_db", ageHours: 30 }) });
  assert.equal(stale.code, 1);
  assert.deepEqual(notReady(stale.report), ["db-backup"]);
  assert.match(
    stale.byName["db-backup"].detail,
    /^the newest database backup under r2:\/\/fixture-db-backups\/db\/fixture_db\/ is 30 h old .*at most 26 h$/u,
  );
  assert.match(stale.byName["db-backup"].action, /pnpm ploi:backups/u);

  const none = await check({ backups: new Map() });
  assert.equal(none.code, 1);
  assert.match(none.byName["db-backup"].detail, /^there is no database backup under /u);
  assert.equal(none.byName["db-restore-test"].status, "warn");
  assert.equal(none.byName["db-restore-test"].detail, "no restore test is recorded");
});

test("a failed restore test makes the Site not ready; an old one only warns", async () => {
  const failed = await check({
    backups: backupObjects({ database: "fixture_db", outcome: "failed" }),
  });
  assert.equal(failed.code, 1);
  assert.deepEqual(notReady(failed.report), ["db-restore-test"]);
  assert.match(
    failed.byName["db-restore-test"].detail,
    /failed: the import failed: ERROR 1064 \(42000\)$/u,
  );

  const old = await check({ backups: backupObjects({ database: "fixture_db", testDays: 40 }) });
  assert.equal(old.code, 0);
  assert.equal(old.byName["db-restore-test"].status, "warn");
  assert.match(
    old.byName["db-restore-test"].detail,
    /passed 40 days ago; they're due every 35 days/u,
  );
});

test("backups kept in the releases bucket, or without a key to list them, aren't ready", async () => {
  const shared = await check({}, { ops: { ...OPS, releases: { bucket: "fixture-db-backups" } } });
  assert.equal(shared.code, 1);
  assert.match(
    shared.byName["db-backup"].detail,
    /backups.bucket is releases.bucket \(fixture-db-backups\): database backups need a bucket of their own/u,
  );
  assert.ok(!shared.fetch.requests.some(({ url }) => url.includes("/fixture-db-backups")));

  const env = { ...SECRETS };
  delete env.BACKUPS_R2_ACCESS_KEY_ID;
  const unlisted = await check({}, { env });
  assert.equal(unlisted.code, 1);
  assert.match(
    unlisted.byName["db-backup"].detail,
    /can't be listed without BACKUPS_R2_ACCESS_KEY_ID/u,
  );

  const { backups, ...withoutBackups } = OPS;
  assert.ok(backups);
  const unset = await check({}, { ops: withoutBackups });
  assert.equal(unset.code, 1);
  assert.match(unset.byName["db-backup"].detail, /gq.ops.json needs backups.bucket/u);
});

test("the database user's grants come from the integrity script, the one Ploi script a check runs", async () => {
  const { code, byName, state } = await check();

  assert.equal(code, 0);
  assert.equal(byName["db-grants"].area, "security");
  assert.equal(
    byName["db-grants"].detail,
    "the CMS's database user has SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, ALTER, INDEX on fixture only, nothing global",
  );
  assert.equal(state.scripts.length, 1);
  assert.equal(state.scripts[0].user, "fixture");
  assert.match(state.scripts[0].content, /SHOW GRANTS FOR CURRENT_USER\(\)/u);
  assert.match(state.scripts[0].content, /wp core verify-checksums/u);
});

test("a database user with global privileges, or another database's, isn't ready; credentials are never shown", async () => {
  const { code, byName, stdout } = await check({
    grants: [
      "GRANT FILE, SUPER ON *.*",
      "GRANT ALL PRIVILEGES ON `fixture`.*",
      "GRANT SELECT ON `other_site`.*",
    ],
  });

  assert.equal(code, 1);
  assert.equal(byName["db-grants"].status, "not-ready");
  assert.equal(
    byName["db-grants"].detail,
    "the CMS's database user has global FILE, SUPER on *.*; SELECT on another database, `other_site`.* (privileges only, no credentials shown)",
  );
  assert.match(
    byName["db-grants"].action,
    /only SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, ALTER, INDEX on fixture\.\*/u,
  );
  assert.ok(!stdout.includes("fixture-db-password-value"));
});

test("Ploi's ALL PRIVILEGES on the Site's own database only warns: the Site stays ready", async () => {
  const { code, byName } = await check({
    grants: ["GRANT USAGE ON *.*", "GRANT ALL PRIVILEGES ON `fixture`.*"],
  });

  assert.equal(code, 0);
  assert.equal(byName["db-grants"].status, "warn");
  assert.equal(
    byName["db-grants"].detail,
    "the CMS's database user: ALL PRIVILEGES on fixture, more than WordPress needs",
  );
});

test("grants WP-CLI can't list, or a script that never ran, leave the privileges unknown", async () => {
  const failed = await check({ grantsExit: 1 });
  assert.equal(failed.code, 1);
  assert.match(failed.byName["db-grants"].detail, /WP-CLI on the CMS's server couldn't list/u);

  const env = { ...SECRETS };
  delete env.PLOI_API_TOKEN;
  const none = await check({}, { env });
  assert.equal(none.byName["db-grants"].status, "not-ready");
  assert.match(none.byName["db-grants"].detail, /can't be read without PLOI_API_TOKEN/u);
});
test("a CMS hostname that is DNS only, or a zone without a sign-in rate limit, isn't ready", async () => {
  const { code, byName } = await check({
    dnsRecords: [
      { id: "r1", type: "A", name: "admin.example.test", content: "203.0.113.10", proxied: false },
    ],
    rateLimit: null,
  });

  assert.equal(code, 1);
  assert.equal(byName["cms-proxied"].status, "not-ready");
  assert.match(byName["cms-proxied"].detail, /A record is DNS only/u);
  assert.match(byName["cms-proxied"].action, /gq cloudflare cms-edge/u);
  assert.equal(byName["login-rate-limit"].status, "not-ready");
  assert.match(
    byName["login-rate-limit"].detail,
    /no enabled rate-limiting rule .* wp-login\.php/u,
  );
});

test("the edge checks report the proxied hostname and the sign-in rule's limits", async () => {
  const { byName } = await check();

  assert.equal(byName["cms-proxied"].detail, "admin.example.test is proxied through Cloudflare");
  assert.match(
    byName["login-rate-limit"].detail,
    /: 5 requests per 10s per IP on wp-login\.php and xmlrpc\.php, then block for 10s$/u,
  );
});

test("without the edge check token, or a CMS hostname with no record, the edge isn't ready", async () => {
  const env = { ...SECRETS };
  delete env.CLOUDFLARE_EDGE_CHECK_API_TOKEN;
  const missing = await check({}, { env });
  for (const name of ["cms-proxied", "login-rate-limit"]) {
    assert.equal(missing.byName[name].status, "not-ready");
    assert.match(missing.byName[name].detail, /without CLOUDFLARE_EDGE_CHECK_API_TOKEN/u);
  }

  const none = await check({ dnsRecords: [] });
  assert.match(
    none.byName["cms-proxied"].detail,
    /no A, AAAA or CNAME record for admin\.example\.test/u,
  );
});

test("a CMS hostname outside the Site's zone only warns: gq-config's throttling is its limit", async () => {
  const ops = { ...OPS, cloudflare: { ...OPS.cloudflare, zoneName: "elsewhere.test" } };
  const { code, byName } = await check({}, { ops });

  assert.equal(code, 0);
  for (const name of ["cms-proxied", "login-rate-limit"]) {
    assert.equal(byName[name].status, "warn");
    assert.match(byName[name].detail, /isn't in the Site's Cloudflare zone \(elsewhere\.test\)/u);
  }
});

const SIGILLO = Object.freeze({
  apiUrl: "https://secrets.example.test",
  projectId: "PROJECT123",
  environments: { local: "dev", staging: "staging" },
});
const WEBHOOK = "https://discord.com/api/webhooks/123456789012345678/fixture-webhook-token_0123";

// gq site check --alert in a Site with Sigillo, whose GQ Platform ops gives
// the webhook `webhook` (none when null; `failing` makes the read fail).
async function alertCheck(overrides = {}, { webhook = WEBHOOK, failing = false, argv = [] } = {}) {
  const fixture = await createFixtureSite({
    ops: { ...OPS, sigillo: SIGILLO },
    files: {
      ...CHECKOUT_FILES,
      "package.json": `${JSON.stringify({ devDependencies: { sigillo: "0.13.0" } })}\n`,
      "node_modules/.bin/sigillo": "#!/bin/sh\n",
    },
  });
  const { fetch, state } = world(overrides);
  const audit = composerAudit(state);
  const exec = recordingExec((call) => {
    const audited = audit(call);
    if (audited) return audited;
    const { args } = call;
    if (failing) return { code: 1, stderr: `denied for ${WEBHOOK}` };
    if (args[0] === "secrets" && args[1] === "get")
      return { stdout: webhook ? `${webhook}\n` : "" };
    return { stdout: "" };
  });
  const result = await fixture.run(["site", "check", "--alert", ...argv], {
    env: SECRETS,
    fetch,
    exec,
  });
  return { ...result, state, exec };
}

const BROKEN_SALTS = `${CMS_ENV.filter((line) => !line.startsWith("AUTH_KEY=")).join("\n")}\n`;

test("--alert posts failed security checks to the fleet's Discord webhook, read from GQ Platform ops", async () => {
  const { code, stdout, stderr, state, exec } = await alertCheck({ cmsEnv: BROKEN_SALTS });

  assert.equal(code, 1);
  // Read at use from GQ Platform ops, never the Site's project.
  const reads = exec.calls.filter(({ args }) => args[0] === "secrets" && args[1] === "get");
  assert.deepEqual(
    reads.map(({ args }) => args),
    [
      [
        "secrets",
        "get",
        "GQ_SECURITY_DISCORD_WEBHOOK_URL",
        "--api-url",
        SIGILLO.apiUrl,
        "--project",
        "01M5Z0QYDH1PPN7N3C4A7KZAXJ",
        "--env",
        "ops",
        "--raw",
        "--force",
      ],
    ],
  );
  assert.equal(state.alerts.length, 1);
  assert.equal(state.alerts[0].url, WEBHOOK);
  const { content, allowed_mentions: mentions } = state.alerts[0].body;
  assert.match(content, /^\*\*Security check failed: fixture \(admin\.example\.test\)\*\*$/mu);
  assert.match(content, /^- wp-salts: AUTH_KEY is missing \(values not shown\)$/mu);
  assert.deepEqual(mentions, { parse: [] });
  assert.match(stderr, /sent the failed security checks/u);
  // Neither the webhook nor a salt is ever printed or sent.
  assert.ok(!`${stdout}${stderr}`.includes(WEBHOOK));
  for (const value of Object.values(WP_SALTS)) assert.ok(!content.includes(value));
});

test("--alert sends nothing, and reads no webhook, when the security checks pass", async () => {
  const { code, state, exec } = await alertCheck();

  assert.equal(code, 0);
  assert.deepEqual(state.alerts, []);
  // composer audit ran; Sigillo never did.
  assert.deepEqual(
    exec.calls.map(({ command }) => command),
    ["composer"],
  );
});

test("an alert that can't be sent is reported without the URL, and the check still fails", async () => {
  for (const [options, overrides, reason] of [
    [{ webhook: null }, {}, /has no GQ_SECURITY_DISCORD_WEBHOOK_URL/u],
    [
      { failing: true },
      {},
      /GQ_SECURITY_DISCORD_WEBHOOK_URL couldn't be read from GQ Platform ops/u,
    ],
    [{ webhook: "https://example.test/hook?token=abc" }, {}, /isn't a Discord webhook URL/u],
    [{}, { webhookStatus: 404 }, /Discord answered HTTP 404/u],
  ]) {
    const { code, stderr, state } = await alertCheck(
      { cmsEnv: BROKEN_SALTS, ...overrides },
      options,
    );
    assert.equal(code, 1);
    assert.match(stderr, /^gq: the security alert wasn't sent: /mu);
    assert.match(stderr, reason);
    assert.ok(!stderr.includes(WEBHOOK) && !stderr.includes("token=abc"), stderr);
    assert.equal(state.alerts.length, overrides.webhookStatus === undefined ? 0 : 1);
  }
});

test("--alert is production's: --local refuses it", async () => {
  const fixture = await createFixtureSite({ ops: OPS });
  const result = await fixture.run(["site", "check", "--local", "--alert"], { env: SECRETS });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /--alert reports production's security checks/u);
});
