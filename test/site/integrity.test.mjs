// gq site check's integrity and malware checks of the production CMS
// (src/site/integrity.mjs), their parts alone: what each report makes of the
// server's state, and the server script itself, run with bash and PHP against
// a CMS directory and a stand-in WP-CLI. The checks through run() are in
// security-schedule.test.mjs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import {
  checkoutEntries,
  integrityChecks,
  integrityMarker,
  integrityScript,
  parseIntegrityReport,
} from "../../src/site/integrity.mjs";
import { cleanIntegrity } from "../support/security-checks.mjs";
import { temporaryDirectory } from "../support/fixture-site.mjs";

const byName = (checks) => Object.fromEntries(checks.map((check) => [check.name, check]));

test("a CMS that is its composer.lock, with clean checksums and uploads, passes every check", () => {
  const checks = integrityChecks(cleanIntegrity(), { "mu-plugins": ["bedrock-autoloader.php"] });

  assert.deepEqual(
    checks.map(({ area, name, status }) => [area, name, status]),
    [
      ["security", "wp-core-checksums", "ok"],
      ["security", "wp-plugin-checksums", "ok"],
      ["security", "wp-plugins-themes", "ok"],
      ["security", "uploads-php", "ok"],
    ],
  );
});

test("changed core or plugin files fail, quoting WP-CLI's findings", () => {
  const report = {
    ...cleanIntegrity(),
    core: {
      exit: 1,
      lines: ["Warning: File doesn't verify against checksum: wp-includes/load.php"],
    },
    plugins: { exit: 1, lines: ['wp-graphql,wp-graphql.php,"Checksum does not match"'] },
  };
  const checks = byName(integrityChecks(report, { "mu-plugins": ["bedrock-autoloader.php"] }));

  assert.equal(checks["wp-core-checksums"].status, "not-ready");
  assert.match(checks["wp-core-checksums"].detail, /wp-includes\/load\.php/u);
  assert.match(checks["wp-core-checksums"].action, /compromise/u);
  assert.equal(checks["wp-plugin-checksums"].status, "not-ready");
  assert.match(checks["wp-plugin-checksums"].detail, /wp-graphql\.php,"Checksum does not match"/u);
});

test("a plugin or theme composer.lock doesn't have, or a version it doesn't lock, fails by name", () => {
  const report = cleanIntegrity();
  report.entries.plugins.push("wp-file-manager/");
  report.entries.themes = [];
  report.versions["wp-plugin/wp-graphql"] = "2.28.0";

  const check = byName(integrityChecks(report, { "mu-plugins": ["bedrock-autoloader.php"] }))[
    "wp-plugins-themes"
  ];

  assert.equal(check.status, "not-ready");
  assert.match(
    check.detail,
    /web\/app\/plugins has wp-file-manager, which neither composer\.lock nor/u,
  );
  assert.match(
    check.detail,
    /composer\.lock has getquick\/getquick-theme, missing from web\/app\/themes/u,
  );
  assert.match(check.detail, /wp-plugin\/wp-graphql 2\.28\.0 \(locked 2\.29\.0\)/u);
});

test("the Site's own must-use files and plugins in its repository are expected", () => {
  const report = cleanIntegrity();
  report.entries["mu-plugins"].push("content-api.php");
  report.entries.plugins.push("site-own/");

  const strict = byName(integrityChecks(report, {}))["wp-plugins-themes"];
  const known = byName(
    integrityChecks(report, {
      "mu-plugins": ["bedrock-autoloader.php", "content-api.php"],
      plugins: ["site-own/"],
    }),
  )["wp-plugins-themes"];

  assert.equal(strict.status, "not-ready");
  assert.match(strict.detail, /bedrock-autoloader\.php, content-api\.php/u);
  assert.equal(known.status, "ok");
});

test("a CMS without composer.lock or Composer's install record can't be compared", () => {
  const check = byName(integrityChecks({ ...cleanIntegrity(), installed: false }))[
    "wp-plugins-themes"
  ];
  assert.equal(check.status, "not-ready");
  assert.match(check.detail, /no readable vendor\/composer\/installed\.json/u);
});

test("PHP in uploads fails, naming the first files and the count", () => {
  const files = Array.from({ length: 10 }, (_, index) => `2026/11/shell-${index}.php`);
  const check = byName(integrityChecks({ ...cleanIntegrity(), uploads: { count: 12, files } }, {}))[
    "uploads-php"
  ];

  assert.equal(check.status, "not-ready");
  assert.match(check.detail, /^web\/app\/uploads holds 12 PHP files: 2026\/11\/shell-0\.php, /u);
  assert.match(check.detail, /shell-9\.php, …$/u);
});

test("the report is read only from its own marked line", () => {
  const marker = integrityMarker("acme-shop");
  assert.equal(marker, "ACME_SHOP_INTEGRITY");
  assert.deepEqual(parseIntegrityReport(`noise\n${marker}={"lock":true}\nmore`, marker), {
    lock: true,
  });
  assert.equal(parseIntegrityReport(`${marker}=not json`, marker), null);
  assert.equal(parseIntegrityReport("OTHER_INTEGRITY={}", marker), null);
});

test("the script reads only, leaves the deploy's deleted core files and the Site's patched plugins out, and fits Ploi", () => {
  const script = integrityScript({
    path: "/home/acme/cms.acme.test",
    marker: "ACME_INTEGRITY",
    patched: ["wpgraphql-blocks"],
  });

  assert.match(script, /^cd '\/home\/acme\/cms\.acme\.test\/apps\/cms'/mu);
  assert.match(
    script,
    /wp core verify-checksums --exclude=readme\.html,license\.txt,wp-config-sample\.php/u,
  );
  assert.match(
    script,
    /wp plugin verify-checksums --all --format=csv --exclude='wpgraphql-blocks'/u,
  );
  for (const write of [
    /\brm\b/u,
    /\bmv\b/u,
    /file_put_contents/u,
    /unlink/u,
    /\bwp (?!core verify|plugin verify)/u,
  ]) {
    assert.doesNotMatch(script, write);
  }
  assert.ok(script.length < 7500, `${script.length} characters`);
});

test("the Site's checkout lists its own web/app entries and patched plugins", async () => {
  const root = await temporaryDirectory();
  await mkdir(join(root, "apps/cms/web/app/mu-plugins"), { recursive: true });
  await writeFile(join(root, "apps/cms/web/app/mu-plugins/content-api.php"), "<?php\n");
  await writeFile(join(root, "apps/cms/web/app/mu-plugins/.gitkeep"), "");
  await mkdir(join(root, "apps/cms/patches/wpgraphql-blocks"), { recursive: true });

  assert.deepEqual(await checkoutEntries(root), {
    entries: { plugins: [], themes: [], "mu-plugins": ["content-api.php"] },
    patched: ["wpgraphql-blocks"],
  });
});

// --- the script, run ---------------------------------------------------------------

const tools = ["bash", "php"].every(
  (command) => spawnSync(command, ["--version"], { stdio: "ignore" }).status === 0,
);
const skip = tools ? false : "bash and php are needed to run the script";

// A Bedrock CMS as a deploy leaves it, and a WP-CLI that answers the two
// checksum commands with `core` and `plugins` ({ exit, output }).
async function server({ core, plugins }) {
  const root = await temporaryDirectory();
  const cms = join(root, "site/apps/cms");
  const write = async (path, content) => {
    await mkdir(join(cms, path, ".."), { recursive: true });
    await writeFile(join(cms, path), content);
  };
  await write(
    "composer.lock",
    JSON.stringify({
      packages: [
        { name: "wp-plugin/wp-graphql", type: "wordpress-plugin", version: "2.29.0" },
        { name: "getquick/getquick-theme", type: "wordpress-theme", version: "0.6.2" },
        {
          name: "getquick/gq-config",
          type: "wordpress-muplugin",
          version: "0.4.3",
          extra: { "installer-name": "gq-config" },
        },
        { name: "roots/wordpress-no-content", type: "wordpress-core", version: "7.1.4" },
        { name: "vlucas/phpdotenv", type: "library", version: "v5.6.2" },
      ],
    }),
  );
  await write(
    "vendor/composer/installed.json",
    JSON.stringify({
      packages: [
        { name: "wp-plugin/wp-graphql", type: "wordpress-plugin", version: "2.29.0" },
        { name: "getquick/getquick-theme", type: "wordpress-theme", version: "0.6.2" },
        { name: "getquick/gq-config", type: "wordpress-muplugin", version: "0.4.3" },
      ],
    }),
  );
  await write("web/app/plugins/wp-graphql/wp-graphql.php", "<?php\n");
  await write("web/app/plugins/wp-file-manager/file_folder_manager.php", "<?php\n");
  await write("web/app/themes/getquick-theme/style.css", "/* */\n");
  await write("web/app/mu-plugins/gq-config/gq-config.php", "<?php\n");
  await write("web/app/mu-plugins/bedrock-autoloader.php", "<?php\n");
  await write("web/app/uploads/index.php", "<?php // Silence is golden.\n");
  await write("web/app/uploads/2026/11/photo.jpg", "jpeg");
  await write("web/app/uploads/2026/11/photo.jpg.php", "<?php eval($_POST['x']);\n");
  await write("web/app/uploads/gravity_forms/x/.htaccess", "deny from all\n");
  const bin = join(root, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "core.txt"), `${core.output}\n`);
  await writeFile(join(bin, "plugins.txt"), `${plugins.output}\n`);
  const wp = join(bin, "wp");
  await writeFile(
    wp,
    `#!/bin/sh
case "$1 $2" in
  "core verify-checksums") cat '${bin}/core.txt'; exit ${core.exit} ;;
  "plugin verify-checksums") cat '${bin}/plugins.txt'; exit ${plugins.exit} ;;
esac
exit 64
`,
  );
  await chmod(wp, 0o755);
  return { path: join(root, "site"), env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } };
}

test(
  "the script reports the server's checksums, packages and PHP in uploads",
  { skip },
  async () => {
    const { path, env } = await server({
      core: {
        exit: 1,
        output:
          "Warning: File doesn't verify against checksum: wp-includes/version.php\nError: WordPress installation doesn't verify against checksums.",
      },
      plugins: {
        exit: 0,
        output: "plugin_name,file,message\nSuccess: Verified 1 of 1 plugins.",
      },
    });
    const marker = "ACME_INTEGRITY";
    const run = spawnSync("bash", ["-c", integrityScript({ path, marker })], {
      env,
      encoding: "utf8",
    });

    const report = parseIntegrityReport(run.stdout, marker);
    assert.ok(report, `${run.stdout}\n${run.stderr}`);
    assert.deepEqual(report.core, {
      exit: 1,
      lines: [
        "Warning: File doesn't verify against checksum: wp-includes/version.php",
        "Error: WordPress installation doesn't verify against checksums.",
      ],
    });
    assert.deepEqual(report.plugins, { exit: 0, lines: [] });
    assert.equal(report.lock, true);
    assert.equal(report.installed, true);
    assert.deepEqual(report.locked, [
      ["wp-plugin/wp-graphql", "plugins", "wp-graphql", "2.29.0"],
      ["getquick/getquick-theme", "themes", "getquick-theme", "0.6.2"],
      ["getquick/gq-config", "mu-plugins", "gq-config", "0.4.3"],
    ]);
    assert.deepEqual(
      Object.fromEntries(Object.entries(report.entries).map(([kind, list]) => [kind, list.sort()])),
      {
        plugins: ["wp-file-manager/", "wp-graphql/"],
        themes: ["getquick-theme/"],
        "mu-plugins": ["bedrock-autoloader.php", "gq-config/"],
      },
    );
    // The empty index.php is allowed; the disguised shell isn't.
    assert.deepEqual(report.uploads, { count: 1, files: ["2026/11/photo.jpg.php"] });

    const checks = byName(integrityChecks(report, { "mu-plugins": ["bedrock-autoloader.php"] }));
    assert.equal(checks["wp-core-checksums"].status, "not-ready");
    assert.equal(checks["wp-plugin-checksums"].status, "ok");
    assert.equal(checks["wp-plugins-themes"].status, "not-ready");
    assert.match(checks["wp-plugins-themes"].detail, /wp-file-manager/u);
    assert.equal(checks["uploads-php"].status, "not-ready");
  },
);

test("the script says so when the CMS isn't where the Ploi site is", { skip }, async () => {
  const marker = "ACME_INTEGRITY";
  const run = spawnSync(
    "bash",
    ["-c", integrityScript({ path: "/nonexistent/gq-integrity", marker })],
    { encoding: "utf8" },
  );
  assert.equal(run.status, 1);
  assert.match(run.stdout, /^ACME_INTEGRITY=nocms$/mu);
});
