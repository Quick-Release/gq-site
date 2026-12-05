// The fleet's security plugins (Two Factor and its WebAuthn provider): every
// Site's apps/cms/composer.json pins them through managed keys, whatever its
// variant or content runtime, beside the content pair's pin on a Site that
// has one; the deploy activates them (test/cms/deploy-script.test.mjs).
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import securityKeys from "../../blueprint/templates/fragments/cms-security-composer.keys.json" with { type: "json" };
import contentComposer from "../../blueprint/templates/apps/cms/composer.json" with { type: "json" };
import commerceComposer from "../../blueprint/templates/commerce/apps/cms/composer.json" with { type: "json" };
import { keyEntries } from "../../src/sync/managed-files.mjs";
import { SECURITY_PACKAGES, SECURITY_PLUGINS } from "../../src/sync/security-plugins.mjs";
import { runGq, temporaryDirectory } from "../support/fixture-site.mjs";
import { hash, newSite, readSite } from "../support/generated-site.mjs";

const COMPOSER = "apps/cms/composer.json";
const PINS = {
  "wp-plugin/two-factor": "0.17.0",
  "wp-plugin/two-factor-provider-webauthn": "2.6.4",
};

test("the blueprint pins Two Factor and its WebAuthn provider, in activation order", () => {
  assert.deepEqual(securityKeys, { require: PINS });
  assert.deepEqual(SECURITY_PACKAGES, Object.keys(PINS));
  assert.deepEqual(SECURITY_PLUGINS, ["two-factor", "two-factor-provider-webauthn"]);
  // Both CMS skeletons start with the same pins.
  for (const skeleton of [contentComposer, commerceComposer]) {
    for (const [name, version] of Object.entries(PINS)) {
      assert.equal(skeleton.require[name], version, name);
    }
  }
});

test("a new Site of either variant records the pins as managed keys and activates them", async () => {
  const content = await newSite();
  const parent = await temporaryDirectory();
  const created = await runGq(["new", "shop", "--project", "shop", "--variant", "commerce"], {
    cwd: parent,
  });
  assert.equal(created.code, 0, created.stderr);

  for (const root of [content.root, join(parent, "shop")]) {
    const lock = JSON.parse(await readSite(root, "gq.lock.json"));
    for (const [name, version] of Object.entries(PINS)) {
      assert.equal(lock.keys[COMPOSER][`require.${name}`], hash(JSON.stringify(version)), name);
    }
    assert.match(
      await readSite(root, "deploy/ploi/admin.sh"),
      /^SECURITY_PLUGINS="two-factor two-factor-provider-webauthn"$/mu,
    );
    assert.equal((await runGq(["sync", "--check"], { cwd: root })).code, 0);
  }
});

test("gq sync adds the pins to an existing Site's composer.json, leaving its own keys", async () => {
  const { root, run } = await newSite();
  const composer = JSON.parse(await readSite(root, COMPOSER));
  for (const name of Object.keys(PINS)) delete composer.require[name];
  await writeFile(join(root, COMPOSER), `${JSON.stringify(composer, null, 2)}\n`);

  const check = await run(["sync", "--check"]);
  assert.equal(check.code, 1);
  assert.match(check.stdout, /^apps\/cms\/composer\.json: pending/mu);
  assert.equal((await run(["sync"])).code, 0);

  const synced = JSON.parse(await readSite(root, COMPOSER));
  assert.deepEqual(synced, { ...composer, require: { ...composer.require, ...PINS } });
  assert.equal((await run(["sync", "--check"])).code, 0);
});

test("a Site's own version of a security pin is an edit gq sync refuses to overwrite", async () => {
  const { root, run } = await newSite();
  const text = (await readSite(root, COMPOSER)).replace(
    '"wp-plugin/two-factor": "0.17.0"',
    '"wp-plugin/two-factor": "0.16.0"',
  );
  await writeFile(join(root, COMPOSER), text);

  const sync = await run(["sync"]);
  assert.equal(sync.code, 1);
  assert.match(sync.stdout + sync.stderr, /require\.wp-plugin\/two-factor/u);
  assert.equal(await readSite(root, COMPOSER), text);
});

test("managed-keys entries for one file are merged; two that would compete are refused", () => {
  assert.deepEqual(
    keyEntries([
      { path: "a.json", template: "one.json", variants: ["content"] },
      { path: "a.json", template: "two.json" },
      { path: "b.json", template: "three.json", initial: "start.json" },
    ]),
    [
      { path: "a.json", templates: ["one.json", "two.json"], variants: ["content"] },
      { path: "b.json", templates: ["three.json"], initial: "start.json" },
    ],
  );
  assert.throws(
    () =>
      keyEntries([
        { path: "b.json", template: "one.json" },
        { path: "b.json", template: "two.json", initial: "start.json" },
      ]),
    /manages keys of b\.json from more than one entry/u,
  );
  assert.throws(
    () =>
      keyEntries([
        { path: "c.yaml", template: "one.yaml" },
        { path: "c.yaml", template: "two.yaml" },
      ]),
    /more than one entry/u,
  );
});
