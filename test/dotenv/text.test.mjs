// The .env reader and editor (src/dotenv-text.mjs): writes only in the strict
// form, reads as the CMS's phpdotenv does.
import assert from "node:assert/strict";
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
