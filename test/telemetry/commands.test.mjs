// `gq telemetry`: a Site's Plugin telemetry credential (gq-platform ADR 0016,
// #320) at the run() seam. A fake gq-telemetry Site registry behind a
// recording fetch follows docs/site-registry.md of gq-telemetry; a fake
// Sigillo behind a recording exec holds the Site's environments and GQ
// Platform `ops`; a fake Ploi holds the CMS's .env. Nothing reaches the
// network or a real credential.
import assert from "node:assert/strict";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
  verify,
} from "node:crypto";
import test from "node:test";
import {
  createFixtureSite,
  json,
  recordingExec,
  recordingFetch,
} from "../support/fixture-site.mjs";

const REGISTRY_URL = "https://telemetry-registry.example.test";
const RECEIVER_URL = "https://telemetry.example.test";
const ACCESS = Object.freeze({ id: "access-client.access", secret: "access-client-secret" });
const PLATFORM = Object.freeze({ projectId: "01M5Z0QYDH1PPN7N3C4A7KZAXJ", env: "ops" });
const SITE_PROJECT = "SITE123";
const SIGILLO_BIN = "node_modules/.bin/sigillo";
const PRIVATE_KEY = "GQ_TELEMETRY_PRIVATE_KEY";
const KEY_ID = "GQ_TELEMETRY_KEY_ID";

const OPS = Object.freeze({
  schemaVersion: 1,
  project: "fixture-site",
  variant: "content",
  domains: { admin: "admin.example.test", frontend: "www.example.test" },
  ploi: { serverId: "12", siteId: "34", systemUser: "fixture" },
  sigillo: {
    apiUrl: "https://secrets.example.test",
    projectId: SITE_PROJECT,
    environments: { local: "dev", staging: "stage", production: "prod", operations: "ops" },
  },
});

function site({ ops = OPS } = {}) {
  return createFixtureSite({
    ops,
    files: {
      "package.json": `${JSON.stringify({ devDependencies: { sigillo: "0.13.0" } })}\n`,
      [SIGILLO_BIN]: "#!/bin/sh\n",
    },
  });
}

// --- Fakes -----------------------------------------------------------------

// Sigillo on secrets.example.test: the Site's project (environments dev,
// stage, prod, ops) and GQ Platform `ops`, holding the registry's address and
// Access service token unless `platform` says otherwise. Values arrive on
// stdin; `stores` maps "<project>/<env>" to a Map of secrets.
function fakeSigillo({ platform = true, failSet = false } = {}) {
  const stores = new Map();
  const store = (project, env) => {
    const key = `${project}/${env}`;
    if (!stores.has(key)) stores.set(key, new Map());
    return stores.get(key);
  };
  if (platform) {
    const ops = store(PLATFORM.projectId, PLATFORM.env);
    ops.set("GQ_TELEMETRY_REGISTRY_URL", REGISTRY_URL);
    ops.set("GQ_TELEMETRY_REGISTRY_CLIENT_ID", ACCESS.id);
    ops.set("GQ_TELEMETRY_REGISTRY_CLIENT_SECRET", ACCESS.secret);
    ops.set("GQ_TELEMETRY_RECEIVER_URL", RECEIVER_URL);
  }
  const exec = recordingExec(({ command, args, input }) => {
    assert.ok(command.endsWith(SIGILLO_BIN), `unexpected child: ${command}`);
    const flag = (name) => args[args.indexOf(name) + 1];
    assert.equal(flag("--api-url"), "https://secrets.example.test");
    const secrets = store(flag("--project"), flag("--env"));
    if (args[0] !== "secrets") return { code: 1, stderr: `unexpected sigillo ${args[0]}` };
    if (args[1] === "set") {
      assert.equal(typeof input, "string", "a value goes over stdin");
      // A provider that repeats what it was given on stderr.
      if (failSet) return { code: 1, stderr: `could not store ${args[2]}=${input}` };
      secrets.set(args[2], input);
      return {};
    }
    if (args[1] === "get") {
      return secrets.has(args[2])
        ? { stdout: `${secrets.get(args[2])}\n` }
        : { code: 1, stderr: "secret not found" };
    }
    return { stdout: [...secrets.keys()].join("\n") };
  });
  exec.secrets = (env, project = SITE_PROJECT) => store(project, env);
  return exec;
}

// gq-telemetry's Site registry (docs/site-registry.md): Access service-token
// headers, staging and production only, a key never registered twice.
// `sites` maps "<site>/<stage>" to its record and public key; `used` is every
// public key ever registered. Anything outside the registry fails the test.
function fakeRegistry({
  ploiEnv,
  tokens = [ACCESS],
  failPut = false,
  ploiPatchFails = false,
} = {}) {
  const sites = new Map();
  const used = new Set();
  const ploi = { env: ploiEnv, patchFails: ploiPatchFails };
  const record = (siteId, stage, entry) => ({
    site_id: siteId,
    stage,
    status: entry.status,
    key_id: entry.publicKey ? keyIdOf(entry.publicKey) : null,
    updated_at: "2026-11-30T09:00:00.000Z",
  });

  const fetch = recordingFetch(async ({ url, method, headers, body }) => {
    const { origin, pathname } = new URL(url);
    if (origin === "https://ploi.io") return ploiRespond({ pathname, method, body, ploi });
    assert.equal(origin, REGISTRY_URL);
    const admitted = tokens.some(
      ({ id, secret }) =>
        headers["CF-Access-Client-Id"] === id && headers["CF-Access-Client-Secret"] === secret,
    );
    if (!admitted) {
      return json({ error: "access_denied" }, 403);
    }
    const match = /^\/v1\/registry\/sites\/([^/]+)\/([^/]+)(?:\/(key|status))?$/u.exec(pathname);
    assert.ok(match, `unexpected registry path ${pathname}`);
    const [, siteId, stage, resource] = match;
    if (stage !== "staging" && stage !== "production") {
      return json({ error: "invalid_stage" }, 400);
    }
    const id = `${siteId}/${stage}`;
    const entry = sites.get(id);

    if (resource === "key" && method === "PUT") {
      if (failPut) return json({ error: "internal" }, 500);
      const { public_key: publicKey } = JSON.parse(body);
      if (Buffer.from(publicKey, "base64").length !== 32) {
        return json({ error: "invalid_public_key" }, 400);
      }
      if (entry?.publicKey === publicKey) return json(record(siteId, stage, entry));
      if (used.has(publicKey)) return json({ error: "key_already_used" }, 409);
      used.add(publicKey);
      const next = { status: entry?.status ?? "active", publicKey };
      sites.set(id, next);
      return json(record(siteId, stage, next));
    }
    if (!entry) return json({ error: "unknown_site" }, 404);
    if (resource === "key" && method === "DELETE") {
      entry.publicKey = null;
      return json(record(siteId, stage, entry));
    }
    if (resource === "status" && method === "PUT") {
      const { status } = JSON.parse(body);
      if (status !== "active" && status !== "off") return json({ error: "invalid_status" }, 400);
      entry.status = status;
      return json(record(siteId, stage, entry));
    }
    if (resource === undefined && method === "GET") return json(record(siteId, stage, entry));
    throw new Error(`unexpected registry request ${method} ${pathname}`);
  });
  return { fetch, sites, used, ploi };
}

// Ploi server 12 / site 34's .env, for `gq telemetry ploi`.
function ploiRespond({ pathname, method, body, ploi }) {
  assert.equal(pathname, "/api/servers/12/sites/34/env");
  // As Ploi documents it: GET answers { content }, PATCH { message }.
  if (method === "GET") return json({ content: ploi.env });
  if (method === "PATCH") {
    const { content } = JSON.parse(body);
    // A validation error that repeats the .env it was given.
    if (ploi.patchFails) return json({ message: `The content is invalid: ${content}` }, 422);
    ploi.env = content;
    return json({ message: "The env file has been updated." });
  }
  throw new Error(`unexpected Ploi request ${method} ${pathname}`);
}

// The contract's key ID: lowercase hex SHA-256 of the raw 32-byte public key.
function keyIdOf(publicKeyBase64) {
  return createHash("sha256").update(Buffer.from(publicKeyBase64, "base64")).digest("hex");
}

// An Ed25519 private key from the 32-byte seed gq stores (base64).
const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
function privateKeyFromSeed(seedBase64) {
  const seed = Buffer.from(seedBase64, "base64");
  assert.equal(seed.length, 32, "the private key is a 32-byte seed in base64");
  return createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
}

function publicKeyFromBase64(publicKeyBase64) {
  return createPublicKey({
    key: {
      kty: "OKP",
      crv: "Ed25519",
      x: Buffer.from(publicKeyBase64, "base64").toString("base64url"),
    },
    format: "jwk",
  });
}

// What the stored private key signs, the registered public key verifies, and
// the stored key ID is the registered key's.
function assertCredentialPair({ seed, keyId, publicKey }) {
  const message = Buffer.from("gq-telemetry-v1\nPOST\n/v1/snapshots");
  const signature = sign(null, message, privateKeyFromSeed(seed));
  assert.ok(verify(null, message, publicKeyFromBase64(publicKey), signature));
  assert.equal(keyId, keyIdOf(publicKey));
}

// The key ID of the public key a stored seed belongs to.
function keyIdOfSeed(seedBase64) {
  const { x } = createPublicKey(privateKeyFromSeed(seedBase64)).export({ format: "jwk" });
  return keyIdOf(Buffer.from(x, "base64url").toString("base64"));
}

const newSeed = () => randomBytes(32).toString("base64");

function assertNeverShown(result, exec, value) {
  assert.ok(!result.stdout.includes(value) && !result.stderr.includes(value), "never printed");
  for (const { args } of exec.calls) assert.ok(!args.includes(value), "never in argv");
}

// The test helpers agree with gq-telemetry's published signing vector
// (contract/signing/vector.json): RFC 8032's first test key.
test("the test's key helpers reproduce gq-telemetry's signing vector", () => {
  const seed = "nWGxne/9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A=";
  const publicKey = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=";
  assert.equal(
    keyIdOf(publicKey),
    "21fe31dfa154a261626bf854046fd2271b7bed4b6abe45aa58877ef47f9721b9",
  );
  assertCredentialPair({ seed, keyId: keyIdOf(publicKey), publicKey });
});

// --- Provision -------------------------------------------------------------

test("telemetry provision keeps a new private key in the stage's Sigillo and registers its public key", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry();

  const result = await fixture.run(["telemetry", "provision", "staging"], {
    fetch: registry.fetch,
    exec: sigillo,
  });

  assert.equal(result.code, 0, result.stderr);
  const stage = sigillo.secrets("stage");
  const seed = stage.get(PRIVATE_KEY);
  const keyId = keyIdOfSeed(seed);
  const entry = registry.sites.get("fixture-site/staging");
  assert.equal(entry.status, "active");
  assertCredentialPair({ seed, keyId, publicKey: entry.publicKey });
  assert.equal(stage.has(KEY_ID), false, "the key ID is derived from the seed, never kept apart");
  assert.equal(sigillo.secrets("prod").size, 0, "production is untouched");
  assert.equal(registry.sites.has("fixture-site/production"), false);
  assert.match(result.stdout, new RegExp(keyId, "u"));
  assertNeverShown(result, sigillo, seed);
  for (const { body } of registry.fetch.requests) assert.ok(!String(body).includes(seed));
});

test("telemetry refuses local and dev: they never get a credential, so they can never send", async () => {
  const fixture = await site();
  for (const stage of ["local", "dev", "development"]) {
    for (const action of ["provision", "rotate"]) {
      const sigillo = fakeSigillo();
      const registry = fakeRegistry();
      const result = await fixture.run(["telemetry", action, stage], {
        fetch: registry.fetch,
        exec: sigillo,
      });
      assert.equal(result.code, 1);
      assert.match(result.stderr, new RegExp(`${stage} never gets a telemetry credential`, "u"));
      assert.equal(registry.fetch.requests.length, 0, "nothing reaches the registry");
      assert.equal(sigillo.calls.length, 0, "nothing reaches Sigillo");
    }
  }
  const unknown = await fixture.run(["telemetry", "provision", "preview"]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /Unknown telemetry stage: preview\. Use staging or production\./u);
});

// --- Rotate ----------------------------------------------------------------

test("telemetry rotate replaces one Site's key for one stage, leaving every other key registered", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry();
  const run = (argv) => fixture.run(argv, { fetch: registry.fetch, exec: sigillo });
  assert.equal((await run(["telemetry", "provision", "staging"])).code, 0);
  assert.equal((await run(["telemetry", "provision", "production"])).code, 0);
  // Another Site in the same registry.
  registry.sites.set("other-site/staging", { status: "active", publicKey: "b3RoZXI=" });
  const before = sigillo.secrets("stage").get(PRIVATE_KEY);
  const oldStaging = registry.sites.get("fixture-site/staging").publicKey;
  const production = registry.sites.get("fixture-site/production").publicKey;

  const result = await run(["telemetry", "rotate", "staging"]);

  assert.equal(result.code, 0, result.stderr);
  const staging = registry.sites.get("fixture-site/staging");
  assert.notEqual(staging.publicKey, oldStaging, "a new key pair, never the old one");
  assert.notEqual(sigillo.secrets("stage").get(PRIVATE_KEY), before);
  assertCredentialPair({
    seed: sigillo.secrets("stage").get(PRIVATE_KEY),
    keyId: keyIdOfSeed(sigillo.secrets("stage").get(PRIVATE_KEY)),
    publicKey: staging.publicKey,
  });
  assert.equal(registry.sites.get("fixture-site/production").publicKey, production);
  assert.equal(registry.sites.get("other-site/staging").publicKey, "b3RoZXI=");
  assert.ok(registry.fetch.requests.every(({ url }) => !url.includes("other-site")));
});

test("telemetry provision refuses a stage that already has a key; rotate needs one", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry();
  const run = (argv) => fixture.run(argv, { fetch: registry.fetch, exec: sigillo });

  const rotateFirst = await run(["telemetry", "rotate", "staging"]);
  assert.equal(rotateFirst.code, 1);
  assert.match(
    rotateFirst.stderr,
    /fixture-site staging has no telemetry key to rotate; run gq telemetry provision staging/u,
  );

  assert.equal((await run(["telemetry", "provision", "staging"])).code, 0);
  const kept = sigillo.secrets("stage").get(PRIVATE_KEY);
  const again = await run(["telemetry", "provision", "staging"]);
  assert.equal(again.code, 1);
  assert.match(
    again.stderr,
    /fixture-site staging already has telemetry key [0-9a-f]{64}; rotate it with gq telemetry rotate staging/u,
  );
  assert.equal(sigillo.secrets("stage").get(PRIVATE_KEY), kept, "the stored key is kept");
});

// --- Revoke, off and on ----------------------------------------------------

test("telemetry revoke leaves the stage with no key, and a new provision issues a fresh one", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry();
  const run = (argv) => fixture.run(argv, { fetch: registry.fetch, exec: sigillo });
  assert.equal((await run(["telemetry", "provision", "staging"])).code, 0);
  assert.equal((await run(["telemetry", "provision", "production"])).code, 0);
  const production = registry.sites.get("fixture-site/production").publicKey;

  const result = await run(["telemetry", "revoke", "staging"]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Revoked fixture-site staging's telemetry key/u);
  assert.equal(registry.sites.get("fixture-site/staging").publicKey, null);
  assert.equal(registry.sites.get("fixture-site/production").publicKey, production);

  const reprovision = await run(["telemetry", "provision", "staging"]);
  assert.equal(reprovision.code, 0, reprovision.stderr);
  assert.ok(registry.sites.get("fixture-site/staging").publicKey);

  const unknown = await fixture.run(["telemetry", "revoke", "staging"], {
    fetch: fakeRegistry().fetch,
    exec: fakeSigillo(),
  });
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /fixture-site staging isn't in the telemetry registry/u);
});

test("telemetry off and on switch one stage of the Site, keeping its key", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry();
  const run = (argv) => fixture.run(argv, { fetch: registry.fetch, exec: sigillo });
  assert.equal((await run(["telemetry", "provision", "staging"])).code, 0);
  assert.equal((await run(["telemetry", "provision", "production"])).code, 0);
  const key = registry.sites.get("fixture-site/production").publicKey;

  const off = await run(["telemetry", "off", "production"]);
  assert.equal(off.code, 0, off.stderr);
  assert.match(off.stdout, /fixture-site production is switched off/u);
  assert.equal(registry.sites.get("fixture-site/production").status, "off");
  assert.equal(registry.sites.get("fixture-site/production").publicKey, key);
  assert.equal(registry.sites.get("fixture-site/staging").status, "active");

  const on = await run(["telemetry", "on", "production"]);
  assert.equal(on.code, 0, on.stderr);
  assert.match(on.stdout, /fixture-site production is switched on/u);
  assert.equal(registry.sites.get("fixture-site/production").status, "active");
  assert.equal(registry.sites.get("fixture-site/production").publicKey, key);

  for (const action of ["revoke", "off", "on"]) {
    const local = await run(["telemetry", action, "local"]);
    assert.equal(local.code, 1);
    assert.match(local.stderr, /local never gets a telemetry credential/u);
  }
});

// --- Status ----------------------------------------------------------------

test("telemetry status passes only when the registered key is the one the stage's Sigillo keeps", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry();
  const run = (argv) => fixture.run(argv, { fetch: registry.fetch, exec: sigillo });

  const none = await run(["telemetry", "status", "staging"]);
  assert.equal(none.code, 1);
  assert.match(none.stdout, /fixture-site staging isn't registered/u);

  assert.equal((await run(["telemetry", "provision", "staging"])).code, 0);
  const keyId = keyIdOfSeed(sigillo.secrets("stage").get(PRIVATE_KEY));
  assert.equal(keyId, keyIdOf(registry.sites.get("fixture-site/staging").publicKey));
  const ok = await run(["telemetry", "status", "staging", "--json"]);
  assert.equal(ok.code, 0, ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout), {
    siteId: "fixture-site",
    stage: "staging",
    registered: true,
    status: "active",
    keyId,
    sigilloKeyId: keyId,
    ok: true,
  });
  assertNeverShown(ok, sigillo, sigillo.secrets("stage").get(PRIVATE_KEY));

  assert.equal((await run(["telemetry", "off", "staging"])).code, 0);
  const off = await run(["telemetry", "status", "staging"]);
  assert.equal(off.code, 0, off.stderr);
  assert.match(off.stdout, /switched off/u);

  // An interrupted rotation: Sigillo holds a seed the registry never got.
  const unregistered = newSeed();
  sigillo.secrets("stage").set(PRIVATE_KEY, unregistered);
  const drifted = await run(["telemetry", "status", "staging"]);
  assert.equal(drifted.code, 1);
  assert.match(
    drifted.stdout,
    new RegExp(`Sigillo stage keeps key ${keyIdOfSeed(unregistered)}, not the registered`, "u"),
  );

  assert.equal((await run(["telemetry", "revoke", "staging"])).code, 0);
  const revoked = await run(["telemetry", "status", "staging"]);
  assert.equal(revoked.code, 1);
  assert.match(revoked.stdout, /has no key/u);
});

// --- The CMS ---------------------------------------------------------------

const PLOI_ENV = "DB_NAME='fixture'\nAUTH_KEY='kept-salt'\n";

test("telemetry ploi gives the Ploi site's CMS the stage's credential from Sigillo, never from the command's environment", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry({ ploiEnv: PLOI_ENV });
  const run = (argv, env = {}) => fixture.run(argv, { env, fetch: registry.fetch, exec: sigillo });
  assert.equal((await run(["telemetry", "provision", "staging"])).code, 0);
  assert.equal((await run(["telemetry", "provision", "production"])).code, 0);
  const production = sigillo.secrets("prod");
  // As under `gq sigillo run staging`: the Ploi token beside staging's key.
  const stagingEnv = {
    PLOI_API_TOKEN: "ploi-secret",
    [PRIVATE_KEY]: sigillo.secrets("stage").get(PRIVATE_KEY),
    [KEY_ID]: keyIdOfSeed(sigillo.secrets("stage").get(PRIVATE_KEY)),
  };

  const dryRun = await run(["telemetry", "ploi", "production", "--dry-run"], stagingEnv);
  assert.equal(dryRun.code, 0, dryRun.stderr);
  assert.match(dryRun.stdout, /~ GQ_TELEMETRY_PRIVATE_KEY/u);
  assert.equal(registry.ploi.env, PLOI_ENV);

  const result = await run(["telemetry", "ploi", "production"], stagingEnv);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(
    registry.ploi.env,
    PLOI_ENV +
      `${PRIVATE_KEY}='${production.get(PRIVATE_KEY)}'\n` +
      `${KEY_ID}='${keyIdOfSeed(production.get(PRIVATE_KEY))}'\n` +
      `GQ_TELEMETRY_SITE_ID='fixture-site'\n` +
      `GQ_TELEMETRY_URL='${RECEIVER_URL}'\n`,
  );
  assertNeverShown(result, sigillo, production.get(PRIVATE_KEY));

  const again = await run(["telemetry", "ploi", "production"], stagingEnv);
  assert.equal(again.code, 0, again.stderr);
  assert.match(
    again.stdout,
    /already has fixture-site production's telemetry settings: key [0-9a-f]{64}, switched on/u,
  );
  const patches = registry.fetch.requests.filter(({ method }) => method === "PATCH");
  assert.equal(patches.length, 1);
});

test("telemetry ploi names what's missing first: a registration, or the registered key's seed in Sigillo", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry({ ploiEnv: PLOI_ENV });
  const run = (argv) =>
    fixture.run(argv, {
      env: { PLOI_API_TOKEN: "ploi-secret" },
      fetch: registry.fetch,
      exec: sigillo,
    });

  const unregistered = await run(["telemetry", "ploi", "production"]);
  assert.equal(unregistered.code, 1);
  assert.match(
    unregistered.stderr,
    /fixture-site production isn't in the telemetry registry; run gq telemetry provision production first/u,
  );

  assert.equal((await run(["telemetry", "provision", "production"])).code, 0);
  sigillo.secrets("prod").delete(PRIVATE_KEY);
  const lost = await run(["telemetry", "ploi", "production"]);
  assert.equal(lost.code, 1);
  assert.match(
    lost.stderr,
    /Sigillo prod has no GQ_TELEMETRY_PRIVATE_KEY for the registered key [0-9a-f]{64}: run gq telemetry rotate production/u,
  );
  assert.doesNotMatch(lost.stderr, /secret not found/u, "Sigillo's own stderr isn't repeated");
  assert.equal(registry.ploi.env, PLOI_ENV);

  const local = await run(["telemetry", "ploi", "local"]);
  assert.equal(local.code, 1);
  assert.match(local.stderr, /local never gets a telemetry credential/u);
});

// --- The registry's access -------------------------------------------------

test("telemetry reads the registry's Access service token from GQ Platform ops, sends it as Access headers, never shows it", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry();

  const result = await fixture.run(["telemetry", "provision", "production"], {
    fetch: registry.fetch,
    exec: sigillo,
  });

  assert.equal(result.code, 0, result.stderr);
  for (const { url, headers } of registry.fetch.requests) {
    assert.ok(url.startsWith(`${REGISTRY_URL}/v1/registry/sites/fixture-site/production`));
    assert.equal(headers["CF-Access-Client-Id"], ACCESS.id);
    assert.equal(headers["CF-Access-Client-Secret"], ACCESS.secret);
  }
  assertNeverShown(result, sigillo, ACCESS.secret);
});

// gq-platform ADR 0013: GQ Platform `ops` wins over a Site's copy, which is
// only a warned fallback while `ops` can't give the name.
const SITE_COPY = Object.freeze({
  GQ_TELEMETRY_REGISTRY_URL: "https://stale-registry.example.test",
  GQ_TELEMETRY_REGISTRY_CLIENT_ID: "stale-client.access",
  GQ_TELEMETRY_REGISTRY_CLIENT_SECRET: "stale-client-secret",
  GQ_TELEMETRY_RECEIVER_URL: "https://stale-receiver.example.test",
});

test("GQ Platform ops wins over a Site's copy of the telemetry fleet settings, without a warning", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry({ ploiEnv: PLOI_ENV });
  const run = (argv) =>
    fixture.run(argv, {
      env: { PLOI_API_TOKEN: "ploi-secret", ...SITE_COPY },
      fetch: registry.fetch,
      exec: sigillo,
    });

  const provision = await run(["telemetry", "provision", "production"]);
  const ploi = await run(["telemetry", "ploi", "production"]);

  assert.equal(provision.code, 0, provision.stderr);
  assert.equal(ploi.code, 0, ploi.stderr);
  for (const { url, headers } of registry.fetch.requests) {
    if (url.startsWith("https://ploi.io")) continue;
    assert.ok(url.startsWith(REGISTRY_URL), url);
    assert.equal(headers["CF-Access-Client-Secret"], ACCESS.secret);
  }
  assert.match(registry.ploi.env, new RegExp(`^GQ_TELEMETRY_URL='${RECEIVER_URL}'$`, "mu"));
  assert.doesNotMatch(provision.stderr + ploi.stderr, /warning|instead of the fleet's/u);
});

test("a Site's copy of the telemetry fleet settings is used only while GQ Platform ops lacks them, with a warning naming them", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo({ platform: false });
  const registry = fakeRegistry({ ploiEnv: PLOI_ENV });

  const missing = await fixture.run(["telemetry", "provision", "staging"], {
    fetch: registry.fetch,
    exec: sigillo,
  });
  assert.equal(missing.code, 1);
  assert.match(
    missing.stderr,
    /GQ_TELEMETRY_REGISTRY_URL, GQ_TELEMETRY_REGISTRY_CLIENT_ID, GQ_TELEMETRY_REGISTRY_CLIENT_SECRET are missing: .*GQ Platform ops \(Sigillo project 01M5Z0QYDH1PPN7N3C4A7KZAXJ\) has no /u,
  );
  assert.equal(registry.fetch.requests.length, 0);
  assert.equal(sigillo.secrets("stage").size, 0);

  const fallback = await fixture.run(["telemetry", "provision", "staging"], {
    env: {
      GQ_TELEMETRY_REGISTRY_URL: REGISTRY_URL,
      GQ_TELEMETRY_REGISTRY_CLIENT_ID: ACCESS.id,
      GQ_TELEMETRY_REGISTRY_CLIENT_SECRET: ACCESS.secret,
    },
    fetch: registry.fetch,
    exec: sigillo,
  });
  assert.equal(fallback.code, 0, fallback.stderr);
  assert.ok(registry.sites.get("fixture-site/staging").publicKey);
  assert.match(
    fallback.stderr,
    /using this Site's own GQ_TELEMETRY_REGISTRY_URL, GQ_TELEMETRY_REGISTRY_CLIENT_ID and GQ_TELEMETRY_REGISTRY_CLIENT_SECRET instead of the fleet's in GQ Platform ops/u,
  );
  assert.ok(!fallback.stderr.includes(ACCESS.secret), "names only, never values");
});

test("telemetry reports the registry's refusal by its code, never the service token", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  sigillo
    .secrets(PLATFORM.env, PLATFORM.projectId)
    .set("GQ_TELEMETRY_REGISTRY_CLIENT_SECRET", "wrong-secret");
  const registry = fakeRegistry();

  const denied = await fixture.run(["telemetry", "off", "staging"], {
    fetch: registry.fetch,
    exec: sigillo,
  });

  assert.equal(denied.code, 1);
  assert.match(denied.stderr, /The telemetry registry refused GET staging \(403: access_denied\)/u);
  assert.ok(!denied.stderr.includes("wrong-secret"));
});

test("an offboarded Site refuses to issue, deliver or switch on a credential, and still revokes, switches off, checks and clears its CMS", async () => {
  const fixture = await site({
    ops: { ...OPS, offboarded: { phase: "cut", at: "2026-11-01T00:00:00.000Z" } },
  });
  const sigillo = fakeSigillo();
  const delivered = `${PLOI_ENV}GQ_TELEMETRY_PRIVATE_KEY='old-seed'\nGQ_TELEMETRY_KEY_ID='old-id'\n`;
  const registry = fakeRegistry({ ploiEnv: delivered });
  registry.sites.set("fixture-site/production", { status: "active", publicKey: "c3RhZ2luZw==" });
  const run = (argv) =>
    fixture.run(argv, {
      env: { PLOI_API_TOKEN: "ploi-secret" },
      fetch: registry.fetch,
      exec: sigillo,
    });

  for (const action of ["provision", "rotate", "on", "ploi"]) {
    const result = await run(["telemetry", action, "production"]);
    assert.equal(result.code, 1, action);
    assert.match(result.stderr, /is offboarded/u);
  }
  assert.equal(registry.ploi.env, delivered, "an active key is never delivered");

  assert.equal((await run(["telemetry", "off", "production"])).code, 0);
  const cleared = await run(["telemetry", "ploi", "production"]);
  assert.equal(cleared.code, 0, cleared.stderr);
  assert.match(registry.ploi.env, /^GQ_TELEMETRY_DISABLED='1'$/mu);
  assert.match(registry.ploi.env, /^GQ_TELEMETRY_PRIVATE_KEY=''$/mu);
  assert.match(registry.ploi.env, /^GQ_TELEMETRY_KEY_ID=''$/mu);

  assert.equal((await run(["telemetry", "revoke", "production"])).code, 0);
  assert.equal(registry.sites.get("fixture-site/production").publicKey, null);
  const status = await run(["telemetry", "status", "production"]);
  assert.match(status.stdout, /fixture-site production has no key/u);
});

test("telemetry ploi mirrors the stage's off switch to the CMS, and clears it when the stage is on again", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry({ ploiEnv: PLOI_ENV });
  const run = (argv) =>
    fixture.run(argv, {
      env: { PLOI_API_TOKEN: "ploi-secret" },
      fetch: registry.fetch,
      exec: sigillo,
    });
  assert.equal((await run(["telemetry", "provision", "production"])).code, 0);
  assert.equal((await run(["telemetry", "ploi", "production"])).code, 0);
  assert.doesNotMatch(
    registry.ploi.env,
    /GQ_TELEMETRY_DISABLED/u,
    "an active stage adds no switch",
  );

  assert.equal((await run(["telemetry", "off", "production"])).code, 0);
  const off = await run(["telemetry", "ploi", "production"]);
  assert.equal(off.code, 0, off.stderr);
  assert.match(off.stdout, /~ GQ_TELEMETRY_DISABLED/u);
  assert.match(registry.ploi.env, /^GQ_TELEMETRY_DISABLED='1'$/mu);

  assert.equal((await run(["telemetry", "on", "production"])).code, 0);
  const on = await run(["telemetry", "ploi", "production"]);
  assert.equal(on.code, 0, on.stderr);
  assert.match(registry.ploi.env, /^GQ_TELEMETRY_DISABLED=''$/mu);
});

test("telemetry ploi names a receiver URL GQ Platform ops lacks, and changes nothing", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry({ ploiEnv: PLOI_ENV });
  const run = (argv) =>
    fixture.run(argv, {
      env: { PLOI_API_TOKEN: "ploi-secret" },
      fetch: registry.fetch,
      exec: sigillo,
    });
  assert.equal((await run(["telemetry", "provision", "production"])).code, 0);
  sigillo.secrets(PLATFORM.env, PLATFORM.projectId).delete("GQ_TELEMETRY_RECEIVER_URL");

  const result = await run(["telemetry", "ploi", "production"]);

  assert.equal(result.code, 1);
  assert.match(
    result.stderr,
    /GQ_TELEMETRY_RECEIVER_URL is missing: .*GQ Platform ops \(Sigillo project 01M5Z0QYDH1PPN7N3C4A7KZAXJ\) has no GQ_TELEMETRY_RECEIVER_URL/u,
  );
  assert.equal(registry.ploi.env, PLOI_ENV);
});

test("telemetry ploi delivers only the key the registry holds, by the key ID of the seed Sigillo keeps", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry({ ploiEnv: PLOI_ENV });
  const run = (argv) =>
    fixture.run(argv, {
      env: { PLOI_API_TOKEN: "ploi-secret" },
      fetch: registry.fetch,
      exec: sigillo,
    });
  assert.equal((await run(["telemetry", "provision", "production"])).code, 0);
  // A key ID kept beside the seed is never trusted.
  sigillo
    .secrets("prod")
    .set(KEY_ID, keyIdOf(registry.sites.get("fixture-site/production").publicKey));
  const unregistered = newSeed();
  sigillo.secrets("prod").set(PRIVATE_KEY, unregistered);

  const stale = await run(["telemetry", "ploi", "production"]);

  assert.equal(stale.code, 1);
  assert.match(
    stale.stderr,
    new RegExp(
      `Sigillo prod keeps key ${keyIdOfSeed(unregistered)}, not the registered [0-9a-f]{64}: run gq telemetry rotate production`,
      "u",
    ),
  );
  assert.equal(registry.ploi.env, PLOI_ENV);
  assert.ok(!registry.fetch.requests.some(({ method }) => method === "PATCH"));
});

test("telemetry ploi refuses a receiver URL that isn't a bare HTTPS origin", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry({ ploiEnv: PLOI_ENV });
  const run = (argv) =>
    fixture.run(argv, {
      env: { PLOI_API_TOKEN: "ploi-secret" },
      fetch: registry.fetch,
      exec: sigillo,
    });
  assert.equal((await run(["telemetry", "provision", "production"])).code, 0);
  sigillo
    .secrets(PLATFORM.env, PLATFORM.projectId)
    .set("GQ_TELEMETRY_RECEIVER_URL", `${RECEIVER_URL}/v1/snapshots`);

  const result = await run(["telemetry", "ploi", "production"]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /GQ_TELEMETRY_RECEIVER_URL must be an HTTPS origin, with no path/u);
  assert.equal(registry.ploi.env, PLOI_ENV);
});

// --- Pre-merge review (#204) -------------------------------------------------

test("telemetry ploi delivers production only by default: a stage other than ploi.stage is refused, before the registry or Ploi", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry({ ploiEnv: PLOI_ENV });
  const run = (argv) =>
    fixture.run(argv, {
      env: { PLOI_API_TOKEN: "ploi-secret" },
      fetch: registry.fetch,
      exec: sigillo,
    });
  assert.equal((await run(["telemetry", "provision", "staging"])).code, 0);
  const before = registry.fetch.requests.length;

  const result = await run(["telemetry", "ploi", "staging"]);

  assert.equal(result.code, 1);
  assert.match(
    result.stderr,
    /gq\.ops\.json's Ploi site is fixture-site's production CMS \(ploi\.stage\), so gq telemetry ploi delivers production only, not staging/u,
  );
  assert.equal(registry.fetch.requests.length, before, "nothing reaches the registry or Ploi");
  assert.equal(registry.ploi.env, PLOI_ENV);
});

const STAGING_OPS = Object.freeze({ ...OPS, ploi: { ...OPS.ploi, stage: "staging" } });
const STAGING_PLOI_ENV = "DB_NAME='fixture'\nWP_ENV='staging'\nWP_ENVIRONMENT_TYPE='staging'\n";

test("telemetry ploi delivers staging's credential, from Sigillo stage, when ploi.stage is staging", async () => {
  const fixture = await site({ ops: STAGING_OPS });
  const sigillo = fakeSigillo();
  const registry = fakeRegistry({ ploiEnv: STAGING_PLOI_ENV });
  const run = (argv) =>
    fixture.run(argv, {
      env: { PLOI_API_TOKEN: "ploi-secret" },
      fetch: registry.fetch,
      exec: sigillo,
    });
  assert.equal((await run(["telemetry", "provision", "staging"])).code, 0);
  assert.equal((await run(["telemetry", "provision", "production"])).code, 0);
  const seed = sigillo.secrets("stage").get(PRIVATE_KEY);

  const dryRun = await run(["telemetry", "ploi", "staging", "--dry-run"]);
  assert.equal(dryRun.code, 0, dryRun.stderr);
  assert.equal(registry.ploi.env, STAGING_PLOI_ENV);

  const result = await run(["telemetry", "ploi", "staging"]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(
    registry.ploi.env,
    STAGING_PLOI_ENV +
      `${PRIVATE_KEY}='${seed}'\n` +
      `${KEY_ID}='${keyIdOfSeed(seed)}'\n` +
      `GQ_TELEMETRY_SITE_ID='fixture-site'\n` +
      `GQ_TELEMETRY_URL='${RECEIVER_URL}'\n`,
  );
  assertNeverShown(result, sigillo, seed);
  assert.ok(
    !registry.ploi.env.includes(sigillo.secrets("prod").get(PRIVATE_KEY)),
    "production's key never reaches the staging CMS",
  );

  const production = await run(["telemetry", "ploi", "production"]);
  assert.equal(production.code, 1);
  assert.match(
    production.stderr,
    /fixture-site's staging CMS \(ploi\.stage\), so gq telemetry ploi delivers staging only, not production/u,
  );
});

test("telemetry ploi gives no key to a CMS whose WordPress stage isn't the stage, and never sets it; clearing still goes ahead", async () => {
  // WP_ENVIRONMENT_TYPE wins over WP_ENV, as Bedrock reads them.
  const mismatched = "DB_NAME='fixture'\nWP_ENV='staging'\nWP_ENVIRONMENT_TYPE='production'\n";
  const fixture = await site({ ops: STAGING_OPS });
  const sigillo = fakeSigillo();
  const registry = fakeRegistry({ ploiEnv: mismatched });
  const run = (argv) =>
    fixture.run(argv, {
      env: { PLOI_API_TOKEN: "ploi-secret" },
      fetch: registry.fetch,
      exec: sigillo,
    });
  assert.equal((await run(["telemetry", "provision", "staging"])).code, 0);

  for (const dryRun of [true, false]) {
    const result = await run(["telemetry", "ploi", "staging", ...(dryRun ? ["--dry-run"] : [])]);
    assert.equal(result.code, 1);
    assert.match(
      result.stderr,
      /The Ploi \.env's WordPress stage is production \(WP_ENVIRONMENT_TYPE, or WP_ENV\), not staging/u,
    );
    assertNeverShown(result, sigillo, sigillo.secrets("stage").get(PRIVATE_KEY));
  }
  assert.equal(registry.ploi.env, mismatched, "the .env, and its stage, are left as they are");

  // No WP_ENVIRONMENT_TYPE or WP_ENV: Bedrock's production.
  registry.ploi.env = PLOI_ENV;
  const unset = await run(["telemetry", "ploi", "staging"]);
  assert.equal(unset.code, 1);
  assert.match(unset.stderr, /WordPress stage is production/u);

  // A value that isn't a stage is never repeated.
  registry.ploi.env = "DB_NAME='fixture'\nWP_ENVIRONMENT_TYPE='not-a-stage-value'\n";
  const unknown = await run(["telemetry", "ploi", "staging"]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /WordPress stage is something else/u);
  assert.doesNotMatch(unknown.stderr, /not-a-stage-value/u);

  // Switched off, the CMS is cleared whatever its stage: it then sends nothing.
  registry.ploi.env = mismatched;
  assert.equal((await run(["telemetry", "off", "staging"])).code, 0);
  const cleared = await run(["telemetry", "ploi", "staging"]);
  assert.equal(cleared.code, 0, cleared.stderr);
  assert.match(registry.ploi.env, /^GQ_TELEMETRY_DISABLED='1'$/mu);
  assert.match(registry.ploi.env, /^WP_ENVIRONMENT_TYPE='production'$/mu);
});

test("the registry's address and token come from one source: never GQ Platform ops' token with a Site's address", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  // GQ Platform ops gives the token but not the address.
  sigillo.secrets(PLATFORM.env, PLATFORM.projectId).delete("GQ_TELEMETRY_REGISTRY_URL");
  const siteToken = { id: "site-client.access", secret: "site-client-secret" };
  const registry = fakeRegistry({ tokens: [ACCESS, siteToken] });

  const partial = await fixture.run(["telemetry", "off", "staging"], {
    env: { GQ_TELEMETRY_REGISTRY_URL: "https://site-registry.example.test" },
    fetch: registry.fetch,
    exec: sigillo,
  });
  assert.equal(partial.code, 1);
  assert.match(
    partial.stderr,
    /GQ_TELEMETRY_REGISTRY_URL, GQ_TELEMETRY_REGISTRY_CLIENT_ID, GQ_TELEMETRY_REGISTRY_CLIENT_SECRET are missing/u,
  );
  assert.equal(registry.fetch.requests.length, 0, "the fleet token goes nowhere");

  registry.sites.set("fixture-site/staging", { status: "active", publicKey: "c3RhZ2luZw==" });
  const whole = await fixture.run(["telemetry", "off", "staging"], {
    env: {
      GQ_TELEMETRY_REGISTRY_URL: REGISTRY_URL,
      GQ_TELEMETRY_REGISTRY_CLIENT_ID: siteToken.id,
      GQ_TELEMETRY_REGISTRY_CLIENT_SECRET: siteToken.secret,
    },
    fetch: registry.fetch,
    exec: sigillo,
  });
  assert.equal(whole.code, 0, whole.stderr);
  for (const { headers } of registry.fetch.requests) {
    assert.equal(headers["CF-Access-Client-Secret"], siteToken.secret, "the Site's copy, whole");
  }
});

test("a registry redirect fails the command, and the Access token never follows it", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry();
  const elsewhere = [];
  // fetch as Node runs it: it follows a redirect, sending the same custom
  // headers to the new origin, unless the request says `redirect: "error"`.
  async function fetch(url, init = {}) {
    if (!String(url).startsWith(REGISTRY_URL)) return registry.fetch(url, init);
    if (init.redirect === "error") throw new TypeError("fetch failed: unexpected redirect");
    elsewhere.push({ ...init.headers });
    return json({ error: "unknown_site" }, 404);
  }

  const result = await fixture.run(["telemetry", "off", "staging"], { fetch, exec: sigillo });

  assert.equal(result.code, 1);
  assert.deepEqual(elsewhere, [], "nothing followed the redirect");
  assert.ok(!result.stderr.includes(ACCESS.secret));
});

test("the telemetry seed never reaches output when Sigillo or Ploi repeat it in a failure", async () => {
  const fixture = await site();

  const sigillo = fakeSigillo({ failSet: true });
  const registry = fakeRegistry();
  const stored = await fixture.run(["telemetry", "provision", "production"], {
    fetch: registry.fetch,
    exec: sigillo,
  });
  assert.equal(stored.code, 1);
  assert.match(
    stored.stderr,
    /Sigillo prod didn't store GQ_TELEMETRY_PRIVATE_KEY \(exit 1\); nothing was registered/u,
  );
  const [setCall] = sigillo.calls.filter(({ args }) => args[1] === "set");
  assert.ok(!stored.stderr.includes(setCall.input) && !stored.stdout.includes(setCall.input));
  assert.equal(registry.sites.size, 0);

  const working = fakeSigillo();
  const ploi = fakeRegistry({ ploiEnv: PLOI_ENV, ploiPatchFails: true });
  const run = (argv) =>
    fixture.run(argv, { env: { PLOI_API_TOKEN: "ploi-secret" }, fetch: ploi.fetch, exec: working });
  assert.equal((await run(["telemetry", "provision", "production"])).code, 0);
  const seed = working.secrets("prod").get(PRIVATE_KEY);
  const patched = await run(["telemetry", "ploi", "production"]);
  assert.equal(patched.code, 1);
  assert.match(patched.stderr, /Ploi didn't update the \.env \(HTTP 422\)/u);
  assertNeverShown(patched, working, seed);
});

test("telemetry refuses a project that isn't a valid Site ID before any request", async () => {
  for (const project of ["a/../other-site", "Fixture", "-fixture", "fixture site"]) {
    const fixture = await site({ ops: { ...OPS, project } });
    const sigillo = fakeSigillo();
    const registry = fakeRegistry();
    const result = await fixture.run(["telemetry", "off", "staging"], {
      fetch: registry.fetch,
      exec: sigillo,
    });
    assert.equal(result.code, 1, project);
    assert.match(
      result.stderr,
      /isn't a telemetry Site ID: lowercase letters, digits and hyphens/u,
    );
    assert.equal(registry.fetch.requests.length, 0, project);
    assert.equal(sigillo.calls.length, 0, project);
  }
});

test("a rotation the registry refuses keeps the registered key, and rotating again recovers", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry();
  const run = (argv, fetch = registry.fetch) => fixture.run(argv, { fetch, exec: sigillo });
  assert.equal((await run(["telemetry", "provision", "production"])).code, 0);
  const registered = registry.sites.get("fixture-site/production").publicKey;

  const failing = fakeRegistry({ failPut: true });
  failing.sites.set("fixture-site/production", { status: "active", publicKey: registered });
  const interrupted = await run(["telemetry", "rotate", "production"], failing.fetch);
  assert.equal(interrupted.code, 1);
  assert.equal(failing.sites.get("fixture-site/production").publicKey, registered);

  registry.sites.get("fixture-site/production").publicKey = registered;
  const drifted = await run(["telemetry", "status", "production"]);
  assert.equal(drifted.code, 1);
  assert.match(drifted.stdout, /run gq telemetry rotate production/u);

  assert.equal((await run(["telemetry", "rotate", "production"])).code, 0);
  assert.equal((await run(["telemetry", "status", "production"])).code, 0);
});

test("telemetry ploi switches the CMS off after a revocation, without a key, and empties its credential", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry({ ploiEnv: PLOI_ENV });
  const run = (argv) =>
    fixture.run(argv, {
      env: { PLOI_API_TOKEN: "ploi-secret" },
      fetch: registry.fetch,
      exec: sigillo,
    });
  assert.equal((await run(["telemetry", "provision", "production"])).code, 0);
  assert.equal((await run(["telemetry", "ploi", "production"])).code, 0);
  const seed = sigillo.secrets("prod").get(PRIVATE_KEY);
  assert.equal((await run(["telemetry", "revoke", "production"])).code, 0);
  assert.equal((await run(["telemetry", "off", "production"])).code, 0);

  const result = await run(["telemetry", "ploi", "production"]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(registry.ploi.env, /^GQ_TELEMETRY_DISABLED='1'$/mu);
  assert.match(registry.ploi.env, /^GQ_TELEMETRY_PRIVATE_KEY=''$/mu);
  assert.match(registry.ploi.env, /^GQ_TELEMETRY_KEY_ID=''$/mu);
  assert.ok(!registry.ploi.env.includes(seed));
});

// --- Re-review (#204) ----------------------------------------------------------

const DELIVERED = `${PLOI_ENV}GQ_TELEMETRY_PRIVATE_KEY='old-seed'\nGQ_TELEMETRY_KEY_ID='old-id'\nGQ_TELEMETRY_DISABLED='1'\n`;

function cmsRun(fixture, registry, sigillo) {
  return (argv) =>
    fixture.run(argv, {
      env: { PLOI_API_TOKEN: "ploi-secret" },
      fetch: registry.fetch,
      exec: sigillo,
    });
}

function assertCmsCleared(env) {
  assert.match(env, /^GQ_TELEMETRY_DISABLED='1'$/mu);
  assert.match(env, /^GQ_TELEMETRY_PRIVATE_KEY=''$/mu);
  assert.match(env, /^GQ_TELEMETRY_KEY_ID=''$/mu);
  assert.ok(!env.includes("old-seed") && !env.includes("old-id"));
}

test("telemetry ploi switches the CMS off after a revocation alone, reading neither a seed nor the receiver", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  sigillo.secrets(PLATFORM.env, PLATFORM.projectId).delete("GQ_TELEMETRY_RECEIVER_URL");
  const registry = fakeRegistry({ ploiEnv: DELIVERED });
  // Active, its key revoked.
  registry.sites.set("fixture-site/production", { status: "active", publicKey: null });

  const result = await cmsRun(fixture, registry, sigillo)(["telemetry", "ploi", "production"]);

  assert.equal(result.code, 0, result.stderr);
  assertCmsCleared(registry.ploi.env);
  assert.ok(
    !sigillo.calls.some(({ args }) => args.includes("prod")),
    "the stage's Sigillo isn't read",
  );
});

test("telemetry ploi switches the CMS off while the stage is off, even with its seed gone from Sigillo", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry({ ploiEnv: DELIVERED });
  const run = cmsRun(fixture, registry, sigillo);
  assert.equal((await run(["telemetry", "provision", "production"])).code, 0);
  sigillo.secrets("prod").delete(PRIVATE_KEY);
  assert.equal((await run(["telemetry", "off", "production"])).code, 0);

  const result = await run(["telemetry", "ploi", "production"]);

  assert.equal(result.code, 0, result.stderr);
  assertCmsCleared(registry.ploi.env);
});

test("telemetry ploi empties every assignment of the credential, exported and repeated", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry({
    ploiEnv: [
      "DB_NAME='fixture'",
      "export GQ_TELEMETRY_PRIVATE_KEY='old-a'",
      "GQ_TELEMETRY_PRIVATE_KEY='old-c'",
      "GQ_TELEMETRY_KEY_ID=old-id # a comment",
      "",
    ].join("\n"),
  });
  registry.sites.set("fixture-site/production", { status: "active", publicKey: null });

  const result = await cmsRun(fixture, registry, sigillo)(["telemetry", "ploi", "production"]);

  assert.equal(result.code, 0, result.stderr);
  for (const old of ["old-a", "old-c", "old-id"]) assert.ok(!registry.ploi.env.includes(old), old);
  assert.match(registry.ploi.env, /^DB_NAME='fixture'$/mu);
  assert.match(registry.ploi.env, /^GQ_TELEMETRY_DISABLED='1'$/mu);
});

test("telemetry ploi refuses to edit a .env with any line outside the strict form, changing nothing", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  for (const line of [
    "GQ_TELEMETRY_PRIVATE_KEY = 'spaced'",
    "  GQ_TELEMETRY_KEY_ID='indented'",
    'NOTES.VALUE="dotted"',
    '"QUOTED"=x',
    "OPEN='unterminated",
    "SPACED=has space",
    "lower_case=x",
    "Permission denied",
    "OTHER='ends in =\"'",
  ]) {
    const ploiEnv = `DB_NAME='fixture'\n${line}\n`;
    const registry = fakeRegistry({ ploiEnv });
    registry.sites.set("fixture-site/production", { status: "off", publicKey: null });
    const result = await cmsRun(fixture, registry, sigillo)(["telemetry", "ploi", "production"]);
    assert.equal(result.code, 1, line);
    assert.match(result.stderr, /fix the \.env by hand in Ploi/u, line);
    assert.equal(registry.ploi.env, ploiEnv, line);
  }
});

test("telemetry ploi keeps a .env's trailing blank lines when it appends", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry({ ploiEnv: "DB_NAME='fixture'\n\n\n" });
  registry.sites.set("fixture-site/production", { status: "off", publicKey: null });

  const result = await cmsRun(fixture, registry, sigillo)(["telemetry", "ploi", "production"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(registry.ploi.env, "DB_NAME='fixture'\n\n\nGQ_TELEMETRY_DISABLED='1'\n");
});

test("telemetry ploi sets the off switch as its own line, never inside another value's quoted lines", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const notes =
    'NOTES="first line\nGQ_TELEMETRY_DISABLED=0\nGQ_TELEMETRY_PRIVATE_KEY=inside\nlast line"';
  const registry = fakeRegistry({ ploiEnv: `DB_NAME='fixture'\n${notes}\n` });
  registry.sites.set("fixture-site/production", { status: "off", publicKey: null });

  const result = await cmsRun(fixture, registry, sigillo)(["telemetry", "ploi", "production"]);

  assert.equal(result.code, 0, result.stderr);
  assert.ok(registry.ploi.env.includes(notes), "the quoted value is left as it was");
  assert.match(registry.ploi.env, /\nGQ_TELEMETRY_DISABLED='1'\n$/u, "a top-level line is added");
});

// --- Round 4 ---------------------------------------------------------------------

test("telemetry ploi keeps a .env's line endings, bare CR included", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry({
    ploiEnv: "DB_NAME='fixture'\rGQ_TELEMETRY_PRIVATE_KEY='old-seed'\rCUSTOM='kept'\r",
  });
  registry.sites.set("fixture-site/production", { status: "active", publicKey: null });

  const result = await cmsRun(fixture, registry, sigillo)(["telemetry", "ploi", "production"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(
    registry.ploi.env,
    "DB_NAME='fixture'\rGQ_TELEMETRY_PRIVATE_KEY=''\rCUSTOM='kept'\rGQ_TELEMETRY_DISABLED='1'\r",
  );
});

test("telemetry refuses a fleet URL that carries credentials", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  sigillo
    .secrets(PLATFORM.env, PLATFORM.projectId)
    .set(
      "GQ_TELEMETRY_REGISTRY_URL",
      "https://user:pass-0123456789@telemetry-registry.example.test",
    );
  const registry = fakeRegistry();

  const result = await fixture.run(["telemetry", "off", "staging"], {
    fetch: registry.fetch,
    exec: sigillo,
  });

  assert.equal(result.code, 1);
  assert.match(
    result.stderr,
    /GQ_TELEMETRY_REGISTRY_URL must be an HTTPS origin, with no path or credentials/u,
  );
  assert.ok(!result.stderr.includes("pass-0123456789"));
  assert.equal(registry.fetch.requests.length, 0);
});

test("telemetry ploi never writes over an answer that isn't a .env", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  for (const junk of ["Permission denied", "Error=Permission denied"]) {
    const registry = fakeRegistry({ ploiEnv: junk });
    registry.sites.set("fixture-site/production", { status: "off", publicKey: null });
    const result = await cmsRun(fixture, registry, sigillo)(["telemetry", "ploi", "production"]);
    assert.equal(result.code, 1, junk);
    assert.match(result.stderr, /couldn't read the Ploi site's \.env/u);
    assert.ok(!registry.fetch.requests.some(({ method }) => method === "PATCH"), junk);
  }
});

test("telemetry ploi writes its switch as a literal, never leaving one that resolves through another variable", async () => {
  const fixture = await site();
  const sigillo = fakeSigillo();
  const registry = fakeRegistry({ ploiEnv: 'FLAG=1\nGQ_TELEMETRY_DISABLED="${FLAG}"\n' });
  registry.sites.set("fixture-site/production", { status: "off", publicKey: null });

  const result = await cmsRun(fixture, registry, sigillo)(["telemetry", "ploi", "production"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(registry.ploi.env, "FLAG=1\nGQ_TELEMETRY_DISABLED='1'\n");
});
