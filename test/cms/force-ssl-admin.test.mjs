// The CMS skeleton's apps/cms/config/application.php keeps sign-in and the
// admin on HTTPS (FORCE_SSL_ADMIN) in every environment but development, and
// makes getquick-theme WordPress's default theme (WP_DEFAULT_THEME), which
// no core theme stands in for.
// Runs the generated config under PHP with just enough of roots/wp-config
// and oscarotero/env to load it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { createFixtureSite } from "../support/fixture-site.mjs";
import { readSite } from "../support/generated-site.mjs";

const php = spawnSync("php", ["-v"], { encoding: "utf8" });
const skip = php.status === 0 ? false : "php is not installed";

const STUBS = `<?php
namespace Roots\\WPConfig {
    class Config {
        private static $values = [];
        public static function define($key, $value) { self::$values[$key] = $value; }
        public static function get($key) { return self::$values[$key] ?? null; }
        public static function apply() {}
    }
}
namespace Env {
    class Env {
        const CONVERT_BOOL = 1;
        const CONVERT_NULL = 2;
        const CONVERT_INT = 4;
        const STRIP_QUOTES = 8;
        const LOCAL_FIRST = 16;
        public static $options = 0;
    }
    function env($name) {
        $value = getenv($name);
        return $value === false ? null : $value;
    }
}
`;

// A constant as the generated config defines it with `env`.
async function configValue(name, env = {}) {
  const fixture = await createFixtureSite({
    ops: { schemaVersion: 1, project: "acme", variant: "content" },
  });
  assert.equal((await fixture.run(["sync"])).code, 0);
  const cms = join(fixture.root, "probe");
  await mkdir(join(cms, "config"), { recursive: true });
  await writeFile(
    join(cms, "config/application.php"),
    await readSite(fixture.root, "apps/cms/config/application.php"),
  );
  await writeFile(join(cms, "stubs.php"), STUBS);
  await writeFile(
    join(cms, "index.php"),
    `<?php\nrequire __DIR__ . '/stubs.php';\nrequire __DIR__ . '/config/application.php';\n` +
      `echo json_encode(Roots\\WPConfig\\Config::get('${name}'));\n`,
  );
  const result = spawnSync("php", ["-n", "index.php"], {
    cwd: cms,
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env },
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const forceSslAdmin = (env) => configValue("FORCE_SSL_ADMIN", env);

test("production and staging force HTTPS for sign-in and the admin", { skip }, async () => {
  assert.equal(await forceSslAdmin(), true);
  assert.equal(await forceSslAdmin({ WP_ENV: "production" }), true);
  assert.equal(await forceSslAdmin({ WP_ENV: "staging" }), true);
});

test("development leaves it to WordPress", { skip }, async () => {
  assert.equal(await forceSslAdmin({ WP_ENV: "development" }), null);
});

test(
  "getquick-theme is the theme WordPress installs with and falls back to",
  { skip },
  async () => {
    assert.equal(await configValue("WP_DEFAULT_THEME"), "getquick-theme");
    assert.equal(
      await configValue("WP_DEFAULT_THEME", { WP_ENV: "development" }),
      "getquick-theme",
    );
  },
);

test("neither CMS skeleton installs a core theme beside getquick-theme", async () => {
  for (const variant of ["content", "commerce"]) {
    const fixture = await createFixtureSite({
      ops: { schemaVersion: 1, project: "acme", variant },
    });
    assert.equal((await fixture.run(["sync"])).code, 0);
    const { require } = JSON.parse(await readSite(fixture.root, "apps/cms/composer.json"));
    assert.ok(require["getquick/getquick-theme"], variant);
    assert.deepEqual(
      Object.keys(require).filter((name) => name.startsWith("wp-theme/")),
      [],
      variant,
    );
  }
});
