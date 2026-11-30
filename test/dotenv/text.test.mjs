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

// Runs only with GQ_PHPDOTENV_AUTOLOAD (a vendor/autoload.php with
// vlucas/phpdotenv 5) and php on PATH: the CMS's own loader reads what the
// editor wrote, and must see exactly the values gq verified.
const autoload = process.env.GQ_PHPDOTENV_AUTOLOAD;
test(
  "what the editor writes, the CMS's phpdotenv loads with the same values",
  {
    skip: autoload
      ? false
      : "set GQ_PHPDOTENV_AUTOLOAD to a vendor/autoload.php with vlucas/phpdotenv",
  },
  () => {
    const sources = [
      "DB_NAME='fixture'\nGQ_TELEMETRY_PRIVATE_KEY='old'\n",
      'DB_NAME="fixture"\nPEM="-----BEGIN-----\nabc==\n-----END-----"\n# a comment\nGQ_TELEMETRY_DISABLED=0 # off\n\n',
      "export DB_NAME=fixture\r\nGQ_TELEMETRY_KEY_ID='a'\r\nGQ_TELEMETRY_KEY_ID='b'\r\n",
      "WP_HOME='https://admin.example.test'\nWP_SITEURL=\"${WP_HOME}/wp\"\nDB_NAME=x\n",
      'DB_NAME=fixture # the site\'s database\nA=\'v\' # it\'s\nB="w" # say "hi"\nPEM="a\nb"\n',
    ];
    for (const source of sources) {
      const values = {
        GQ_TELEMETRY_PRIVATE_KEY: "c2VlZC0wMTIzNDU2Nzg5YWJjZGVmMDEyMzQ1Njc4OWFi=",
        GQ_TELEMETRY_KEY_ID: "",
        GQ_TELEMETRY_DISABLED: "1",
      };
      const { output } = applyEnv(source, values);
      const directory = mkdtempSync(join(tmpdir(), "gq-phpdotenv-"));
      writeFileSync(join(directory, ".env"), output);
      const loaded = JSON.parse(
        execFileSync("php", [
          "-r",
          "require $argv[1]; echo json_encode(Dotenv\\Dotenv::createArrayBacked($argv[2])->load());",
          autoload,
          directory,
        ]).toString(),
      );
      for (const [key, value] of Object.entries(values))
        assert.equal(loaded[key], value, `${key} in ${JSON.stringify(output)}`);
      for (const [key, value] of Object.entries(parseDotenv(output))) {
        assert.equal(loaded[key], value, `gq and phpdotenv agree on ${key}`);
      }
    }
  },
);

test("a comment after a value may hold quotes, as phpdotenv allows", () => {
  const source = "DB_NAME=fixture # the site's database\nA='v' # it's\nB=\"w\" # say \"hi\"\n";
  assert.equal(isParseableDotenv(source), true);
  assert.deepEqual(parseDotenv(source), { DB_NAME: "fixture", A: "v", B: "w" });
});

// The forms the editor refuses, each with what phpdotenv makes of it: a span
// that swallows the line appended after it, or an unknown `${NAME}` kept
// literal.
const APPENDED = "GQ_TELEMETRY_KEY_ID='appended'\n";
const REFUSED = [
  ["OTHER='ends in =\"'\n", (loaded) => loaded?.GQ_TELEMETRY_KEY_ID !== "appended"],
  // phpdotenv 5.7.0 reads on past these two closes; 5.8 closes them. Sites pin
  // ^5.0 and may still lock 5.7, so they're refused whichever loader reads them.
  ['PEM="first\nsecond\n" # closed, then a comment\n', () => true],
  ['PEM="first\nsecond\n" \n', () => true],
  [
    'GQ_TELEMETRY_DISABLED="${MISSING}1"\n',
    (loaded) => loaded?.GQ_TELEMETRY_DISABLED === "${MISSING}1",
  ],
];

function phpdotenvLoad(text) {
  const directory = mkdtempSync(join(tmpdir(), "gq-phpdotenv-"));
  writeFileSync(join(directory, ".env"), text);
  try {
    return JSON.parse(
      execFileSync(
        "php",
        [
          "-r",
          "require $argv[1]; echo json_encode(Dotenv\\Dotenv::createArrayBacked($argv[2])->load());",
          autoload,
          directory,
        ],
        { stdio: ["ignore", "pipe", "ignore"] },
      ).toString(),
    );
  } catch {
    return null;
  }
}

test(
  "each form the editor refuses is one phpdotenv really reads differently",
  {
    skip: autoload
      ? false
      : "set GQ_PHPDOTENV_AUTOLOAD to a vendor/autoload.php with vlucas/phpdotenv",
  },
  () => {
    for (const [source, readsDifferently] of REFUSED) {
      assert.throws(
        () => applyEnv(source, { GQ_TELEMETRY_DISABLED: "1" }),
        /fix the \.env by hand/u,
        source,
      );
      assert.ok(readsDifferently(phpdotenvLoad(`${source}${APPENDED}`)), JSON.stringify(source));
    }
  },
);
