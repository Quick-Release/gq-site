// The .env reader and editor (src/dotenv-text.mjs): writes only in the strict
// form, reads as the CMS's phpdotenv does.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { applyEnv, isParseableDotenv, parseDotenv } from "../../src/dotenv-text.mjs";

test("reading still sees the lines the CMS loads that gq won't edit", () => {
  const source = "S3_UPLOADS_KEY = live\n  WP_HOME='https://x'\nDB_NAME=a # main\nDB_NAME=b\n";
  assert.deepEqual(parseDotenv(source), {
    S3_UPLOADS_KEY: "live",
    WP_HOME: "https://x",
    DB_NAME: "b",
  });
  assert.equal(isParseableDotenv(source), false);
  assert.throws(() => applyEnv(source, { X: "1" }), /fix the \.env by hand/u);
});

test("the refusal names no provider when the .env isn't a Ploi one", () => {
  assert.throws(
    () => applyEnv("A = 1\n", { X: "1" }),
    (error) => /fix the \.env by hand/u.test(error.message) && !/Ploi/u.test(error.message),
  );
});

test("the editor refuses a value it can't write as one quoted line", () => {
  assert.throws(() => applyEnv("A=1\n", { B: "it's" }), /can't write B/u);
  assert.throws(() => applyEnv("A=1\n", { B: "two\nlines" }), /can't write B/u);
});

test("the editor refuses any line phpdotenv could read as a different span", () => {
  for (const line of [
    "OTHER='ends in =\"'",
    "OTHER='single\nover two lines'",
    'OTHER="escaped \\" quote"',
    'OTHER="$DB_USER"',
    'OTHER="${lower}"',
    "OTHER=it's",
    'PEM="first\nsecond\n" # closed, then a comment',
    'PEM="first\nsecond\n" ',
    'GQ_TELEMETRY_DISABLED="${MISSING}1"',
  ]) {
    assert.throws(
      () =>
        applyEnv(`DB_NAME='fixture'\n${line}\nGQ_TELEMETRY_KEY_ID='x'\n`, {
          GQ_TELEMETRY_DISABLED: "1",
        }),
      /fix the \.env by hand/u,
      line,
    );
  }
});

test("a value over several lines may close at the end of a line and take a comment", () => {
  const source = 'PEM="first\nsecond" # note\nNEXT=1\n';
  assert.equal(isParseableDotenv(source), true);
  assert.deepEqual(parseDotenv(source), { PEM: "first\nsecond", NEXT: "1" });
});

test("a key gq sets literally is rewritten as its exact quoted literal, whatever it resolved to", () => {
  for (const line of ['GQ_TELEMETRY_DISABLED="${FLAG}"', "GQ_TELEMETRY_DISABLED=1"]) {
    const { output, changed } = applyEnv(
      `FLAG=1\n${line}\n`,
      { GQ_TELEMETRY_DISABLED: "1" },
      { literal: true },
    );
    assert.equal(output, "FLAG=1\nGQ_TELEMETRY_DISABLED='1'\n", line);
    assert.deepEqual(changed, ["GQ_TELEMETRY_DISABLED"], line);
  }
});

test("an unquoted value with ${ is never edited around", () => {
  assert.throws(
    () => applyEnv("FLAG=1\nGQ_TELEMETRY_DISABLED=${FLAG}\n", { GQ_TELEMETRY_DISABLED: "1" }),
    /fix the \.env by hand/u,
  );
});

test("a comment after a value may hold quotes, as phpdotenv allows", () => {
  const source = "DB_NAME=fixture # the site's database\nA='v' # it's\nB=\"w\" # say \"hi\"\n";
  assert.equal(isParseableDotenv(source), true);
  assert.deepEqual(parseDotenv(source), { DB_NAME: "fixture", A: "v", B: "w" });
});

// --- Real phpdotenv ----------------------------------------------------------
// Runs only with GQ_PHPDOTENV_AUTOLOAD (a vendor/autoload.php with
// vlucas/phpdotenv 5) and php on PATH, as CI's ci-composer job runs it.

const autoload = process.env.GQ_PHPDOTENV_AUTOLOAD;
const PHPDOTENV = {
  skip: autoload
    ? false
    : "set GQ_PHPDOTENV_AUTOLOAD to a vendor/autoload.php with vlucas/phpdotenv",
};

// The CMS's own loader, as Bedrock's config/application.php sets it up: an
// immutable repository over $_ENV and putenv, so a variable already in the
// process environment wins. Prints phpdotenv's version and what it loaded
// (null when it refuses the file).
const BEDROCK_LOADER = `require $argv[1];
$version = Composer\\InstalledVersions::getPrettyVersion('vlucas/phpdotenv');
try {
  $repository = Dotenv\\Repository\\RepositoryBuilder::createWithNoAdapters()
    ->addAdapter(Dotenv\\Repository\\Adapter\\EnvConstAdapter::class)
    ->addAdapter(Dotenv\\Repository\\Adapter\\PutenvAdapter::class)
    ->immutable()
    ->make();
  Dotenv\\Dotenv::create($repository, $argv[2])->load();
  $values = array_merge(getenv(), $_ENV);
} catch (Throwable $error) {
  $values = null;
}
echo json_encode(['version' => $version, 'values' => $values]);`;

// What the CMS loads from `text`, with `environment` as its process's.
function bedrockLoad(text, environment = {}) {
  const directory = mkdtempSync(join(tmpdir(), "gq-phpdotenv-"));
  writeFileSync(join(directory, ".env"), text);
  return JSON.parse(
    execFileSync("php", ["-r", BEDROCK_LOADER, autoload, directory], {
      env: { PATH: process.env.PATH, ...environment },
      stdio: ["ignore", "pipe", "ignore"],
    }).toString(),
  );
}

function atLeast(version, major, minor) {
  const [, ma, mi] = /^v?(\d+)\.(\d+)/u.exec(version) ?? [];
  return Number(ma) > major || (Number(ma) === major && Number(mi) >= minor);
}

const TELEMETRY = Object.freeze({
  GQ_TELEMETRY_PRIVATE_KEY: "c2VlZC0wMTIzNDU2Nzg5YWJjZGVmMDEyMzQ1Njc4OWFi=",
  GQ_TELEMETRY_KEY_ID: "",
  GQ_TELEMETRY_DISABLED: "1",
});

test("what the editor writes, the CMS's loader loads with the same values", PHPDOTENV, () => {
  const sources = [
    "DB_NAME='fixture'\nGQ_TELEMETRY_PRIVATE_KEY='old'\n",
    'DB_NAME="fixture"\nPEM="-----BEGIN-----\nabc==\n-----END-----"\n# a comment\nGQ_TELEMETRY_DISABLED=0 # off\n\n',
    "export DB_NAME=fixture\r\nGQ_TELEMETRY_KEY_ID='a'\r\nGQ_TELEMETRY_KEY_ID='b'\r\n",
    "WP_HOME='https://admin.example.test'\nWP_SITEURL=\"${WP_HOME}/wp\"\nDB_NAME=x\n",
    'DB_NAME=fixture # the site\'s database\nA=\'v\' # it\'s\nB="w" # say "hi"\nPEM="a\nb"\n',
    'PEM="first\nsecond" # note\nNEXT=1\n',
  ];
  for (const source of sources) {
    const { output } = applyEnv(source, TELEMETRY, { literal: true });
    const { values } = bedrockLoad(output);
    for (const [key, value] of Object.entries(TELEMETRY)) {
      assert.equal(values?.[key], value, `${key} in ${JSON.stringify(output)}`);
    }
    for (const [key, value] of Object.entries(parseDotenv(output))) {
      assert.equal(values[key], value, `gq and phpdotenv agree on ${key}`);
    }
  }
});

test(
  "telemetry keys are written as literals, whatever the process environment holds",
  PHPDOTENV,
  () => {
    const source = 'FLAG=1\nGQ_TELEMETRY_DISABLED="${FLAG}"\n';
    // As written, the CMS takes FLAG from its environment, not the file.
    assert.equal(bedrockLoad(source, { FLAG: "0" }).values.GQ_TELEMETRY_DISABLED, "0");
    const { output } = applyEnv(source, { GQ_TELEMETRY_DISABLED: "1" }, { literal: true });
    assert.equal(bedrockLoad(output, { FLAG: "0" }).values.GQ_TELEMETRY_DISABLED, "1");
  },
);

// The forms the editor refuses, each with what the installed phpdotenv makes
// of it, the line appended after it included.
const APPENDED = "GQ_TELEMETRY_KEY_ID='appended'\n";
const swallowsAppended = ({ values }) =>
  values === null || values.GQ_TELEMETRY_KEY_ID !== "appended";
// phpdotenv 5.7.0 reads on past a closing `"` that starts its line followed
// by anything; 5.8 closes it. Sites pin ^5.0 and may still lock 5.7, so these
// are refused whichever loader reads them.
const readsOnBefore58 = (loaded) =>
  atLeast(loaded.version, 5, 8)
    ? loaded.values?.PEM === "first\nsecond\n" && loaded.values.GQ_TELEMETRY_KEY_ID === "appended"
    : swallowsAppended(loaded);
const REFUSED = [
  ["OTHER='ends in =\"'\n", swallowsAppended],
  ['PEM="first\nsecond\n" # closed, then a comment\n', readsOnBefore58],
  ['PEM="first\nsecond\n" \n', readsOnBefore58],
  [
    'GQ_TELEMETRY_DISABLED="${MISSING}1"\n',
    ({ values }) => values?.GQ_TELEMETRY_DISABLED === "${MISSING}1",
  ],
  [
    "FLAG=1\nGQ_TELEMETRY_DISABLED=${FLAG}\n",
    ({ values }) => values?.GQ_TELEMETRY_DISABLED === "0",
    { FLAG: "0" },
  ],
];

test("each form the editor refuses is one the CMS's loader reads as tested", PHPDOTENV, () => {
  for (const [source, readsAs, environment] of REFUSED) {
    assert.throws(
      () => applyEnv(source, { GQ_TELEMETRY_DISABLED: "1" }, { literal: true }),
      /fix the \.env by hand/u,
      source,
    );
    assert.ok(readsAs(bedrockLoad(`${source}${APPENDED}`, environment)), JSON.stringify(source));
  }
});
