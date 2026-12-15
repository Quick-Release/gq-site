// `gq release package`'s Composer update, run by real Composer against an
// offline repository shaped like WordPress core's: a metapackage that requires
// exactly its own -no-content version (#224).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { packageUpdateArgs } from "../../src/release/commands.mjs";
import { temporaryDirectory } from "../support/fixture-site.mjs";

const core = (version) => [
  { name: "fixture/wordpress-no-content", version, type: "metapackage" },
  {
    name: "fixture/wordpress",
    version,
    type: "metapackage",
    // Like roots/wordpress: its exact -no-content version, and a dependency
    // the root requires too, which the update must leave alone (no -W).
    require: { "fixture/wordpress-no-content": version, "fixture/other": "^1.0" },
  },
];

// A CMS that requires fixture/wordpress (at `pin`) and fixture/other, which
// fixture/wordpress also requires, from repositories that offer both versions.
async function cms(pin) {
  const root = await temporaryDirectory();
  const write = (require) =>
    writeFile(
      join(root, "composer.json"),
      `${JSON.stringify({
        repositories: [
          { "packagist.org": false },
          {
            type: "package",
            package: [
              ...core("7.1.4"),
              ...core("7.2.0"),
              { name: "fixture/other", version: "1.0.0", type: "metapackage" },
              { name: "fixture/other", version: "1.1.0", type: "metapackage" },
            ],
          },
        ],
        require,
      })}\n`,
    );
  const composer = (args) =>
    spawnSync("composer", [...args, "--no-install", "--no-plugins", "--no-audit"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, COMPOSER_HOME: join(root, ".composer-home") },
    });
  const locked = async () =>
    Object.fromEntries(
      JSON.parse(await readFile(join(root, "composer.lock"), "utf8")).packages.map(
        ({ name, version }) => [name, version],
      ),
    );

  // Locked at 7.1.4 and fixture/other 1.0.0, then the pin moves; fixture/other
  // could now move too.
  await write({ "fixture/wordpress": "7.1.4", "fixture/other": "1.0.0" });
  const first = composer(["update", "--no-interaction"]);
  assert.equal(first.status, 0, first.stderr);
  await write({ "fixture/wordpress": pin, "fixture/other": "^1.0" });
  return { composer, locked };
}

const hasComposer = spawnSync("composer", ["--version"]).status === 0;

test(
  "release package's update moves a core pin with the -no-content version it requires, and nothing else",
  { skip: !hasComposer && "composer is not installed" },
  async () => {
    const { composer, locked } = await cms("7.2.0");

    // What gq ran before #224: a partial update keeps the dependency locked.
    const partial = composer(["update", "fixture/wordpress", "--no-interaction"]);
    assert.notEqual(partial.status, 0);
    assert.match(partial.stderr, /fixed to 7\.1\.4 \(lock file version\) by a partial update/u);

    const updated = composer(packageUpdateArgs("fixture/wordpress"));
    assert.equal(updated.status, 0, updated.stderr);
    assert.deepEqual(await locked(), {
      "fixture/wordpress": "7.2.0",
      "fixture/wordpress-no-content": "7.2.0",
      // A shared root requirement stays where it was locked: -W would move it
      // to 1.1.0.
      "fixture/other": "1.0.0",
    });
  },
);
