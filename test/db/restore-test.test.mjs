// `gq db restore-test` (gq-platform ADR 0017) at the run() seam: the backups
// bucket in memory behind a recording fetch, and Docker faked by a recording
// exec that answers as a disposable MySQL would. Nothing here reaches the
// network or a real database; a real run is `pnpm db:restore-test` in a Site.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { gzipSync } from "node:zlib";

import {
  CORE_TABLES,
  databaseError,
  detectPrefix,
  imageFor,
  MARIADB_IMAGE,
  MYSQL_IMAGE,
} from "../../src/db/restore-test.mjs";
import {
  answerBackups,
  BACKUPS_BUCKET,
  BACKUPS_OPS,
  BACKUPS_SECRETS,
} from "../support/backups-bucket.mjs";
import { createFixtureSite, recordingExec, recordingFetch } from "../support/fixture-site.mjs";

const OPS = Object.freeze({
  schemaVersion: 1,
  project: "fixture",
  variant: "content",
  ploi: { serverId: "12", siteId: "34", database: "fixture_db" },
  cloudflare: { accountId: "account-1" },
  ...BACKUPS_OPS,
});

// A row nothing may ever print or record.
const PRIVATE = "customer-email@example.test";
const SQL = `-- MySQL dump 10.13  Distrib 8.0.40\nINSERT INTO wp_users VALUES (1,'${PRIVATE}');\n`;
const KEY = "db/fixture_db/2026-12-05T02-17-00Z-0123456789abcdef.sql.gz";

function bucket({ manifest = {}, dump = gzipSync(SQL) } = {}) {
  const sha256 = createHash("sha256").update(dump).digest("hex");
  return new Map([
    [
      "db/fixture_db/2026-12-01T02-17-00Z-aaaaaaaaaaaaaaaa.sql.gz",
      {
        body: "old",
        lastModified: "2026-12-01T02:17:30.000Z",
      },
    ],
    [KEY, { body: dump.toString("latin1"), lastModified: "2026-12-05T02:17:30.000Z" }],
    [
      KEY.replace(/\.sql\.gz$/u, ".json"),
      {
        body: JSON.stringify({
          key: KEY,
          bytes: dump.length,
          sha256,
          prefix: "wp_",
          wordpress: "6.9.1",
          ...manifest,
        }),
        lastModified: "2026-12-05T02:17:31.000Z",
      },
    ],
  ]);
}

// R2 through the shared fake, with bodies as bytes (a gzip dump isn't text).
function r2(objects) {
  return recordingFetch(async (request) => {
    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname !== `/${BACKUPS_BUCKET}`) {
      const response = await answerBackups(request, objects);
      if (response.status !== 200) return response;
      return new Response(
        Buffer.from(
          objects.get(decodeURIComponent(pathname.slice(BACKUPS_BUCKET.length + 2))).body,
          "latin1",
        ),
      );
    }
    return (await answerBackups(request, objects)) ?? new Response(null, { status: 404 });
  });
}

// Docker, as a disposable MySQL with a restored WordPress database answers.
function docker({ importResult = {}, tables = CORE_TABLES.map((table) => `wp_${table}`) } = {}) {
  const copied = [];
  const exec = recordingExec(async ({ command, args }) => {
    assert.equal(command, "docker");
    if (args[0] === "version") return { stdout: "29.1.0\n" };
    if (args[0] === "run") return { stdout: "container-id\n" };
    if (args[0] === "cp") {
      copied.push(await readFile(args[1], "utf8"));
      return {};
    }
    if (args[0] === "rm") return {};
    if (args[0] === "exec" && args[2] === "sh") return importResult;
    if (args[0] === "exec") {
      const statement = args[args.indexOf("-e") + 1];
      if (statement === "SELECT 1") return { stdout: "1\n" };
      if (statement.includes("information_schema")) return { stdout: `${tables.join("\n")}\n` };
      if (statement.includes("option_name IN")) return { stdout: "2\n" };
      if (statement.includes("wp_users")) return { stdout: "3\n" };
      if (statement.includes("wp_posts")) return { stdout: "42\n" };
    }
    return { code: 1, stderr: `unexpected docker ${args.join(" ")}` };
  });
  return { exec, copied };
}

async function restoreTest({ objects = bucket(), dockerOptions, argv = [] } = {}) {
  const fixture = await createFixtureSite({ ops: OPS });
  const fetch = r2(objects);
  const { exec, copied } = docker(dockerOptions);
  const result = await fixture.run(["db", "restore-test", ...argv], {
    env: BACKUPS_SECRETS,
    fetch,
    exec,
  });
  const records = [...objects].filter(([key]) => key.startsWith("restore-tests/fixture_db/"));
  const record = records.length === 1 ? JSON.parse(records[0][1].body) : null;
  return { result, record, records, exec, copied };
}

test("restores the newest backup into a disposable database, checks it and records that it passed", async () => {
  const { result, record, exec, copied } = await restoreTest();

  assert.equal(result.code, 0, result.stderr);
  assert.equal(record.outcome, "passed");
  assert.equal(record.backup.key, KEY);
  assert.equal(record.backup.verified, "manifest");
  assert.equal(record.backup.wordpress, "6.9.1");
  assert.equal(record.image, MYSQL_IMAGE);
  assert.deepEqual(record.database, {
    prefix: "wp_",
    tables: CORE_TABLES.length,
    posts: 42,
    users: 3,
  });
  assert.match(record.testedAt, /^\d{4}-\d\d-\d\dT/u);
  // The decompressed dump went into the container, and nowhere it's shown.
  assert.deepEqual(copied, [SQL]);
  for (const text of [result.stdout, result.stderr, JSON.stringify(record)]) {
    assert.ok(!text.includes(PRIVATE));
  }
  const run = exec.calls.find(({ args }) => args[0] === "run").args;
  assert.ok(!run.includes("--publish") && !run.includes("-p"), "no port is published");
  const container = run[run.indexOf("--name") + 1];
  assert.deepEqual(exec.calls.at(-1).args, ["rm", "--force", "--volumes", container]);
  assert.match(
    result.stdout,
    /Passed\. Recorded in r2:\/\/fixture-db-backups\/restore-tests\/fixture_db\//u,
  );
});

test("a backup that doesn't match its manifest fails before any container, and is recorded", async () => {
  const { result, record, exec } = await restoreTest({
    objects: bucket({ manifest: { sha256: "0".repeat(64) } }),
  });

  assert.equal(result.code, 1);
  assert.equal(record.outcome, "failed");
  assert.equal(
    record.failure,
    "the backup doesn't match the size and SHA-256 its manifest records",
  );
  assert.ok(!exec.calls.some(({ args }) => args[0] === "run"));
});

test("a failed import is recorded by its error code, never the message that quotes the dump", async () => {
  const { result, record, exec } = await restoreTest({
    dockerOptions: {
      importResult: {
        code: 1,
        stderr: `ERROR 1064 (42000) at line 2: You have an error near '${PRIVATE}'`,
      },
    },
  });

  assert.equal(result.code, 1);
  assert.equal(record.failure, "the import failed: ERROR 1064 (42000)");
  for (const text of [result.stdout, result.stderr, JSON.stringify(record)]) {
    assert.ok(!text.includes(PRIVATE));
  }
  assert.equal(exec.calls.at(-1).args[0], "rm", "the container is removed");
});

test("a restore without WordPress's core tables fails, naming them", async () => {
  const { result, record } = await restoreTest({
    dockerOptions: { tables: ["wp_options", "wp_posts", "wp_users"] },
  });

  assert.equal(result.code, 1);
  assert.match(record.failure, /^the restored database lacks wp_postmeta, wp_usermeta, /u);
});

test("--backup picks another backup of this Site only; without any, nothing is recorded", async () => {
  const outside = await restoreTest({ argv: ["--backup", "db/other_db/x.sql.gz"] });
  assert.equal(outside.result.code, 1);
  assert.match(outside.result.stderr, /--backup must be a \.sql\.gz key under db\/fixture_db\//u);
  assert.equal(outside.records.length, 0);

  const empty = await restoreTest({ objects: new Map() });
  assert.equal(empty.result.code, 1);
  assert.match(
    empty.result.stderr,
    /There is no backup under r2:\/\/fixture-db-backups\/db\/fixture_db\//u,
  );
  assert.equal(empty.records.length, 0);
});

test("a MariaDB dump restores into MariaDB, and the prefix is found from the tables", () => {
  assert.equal(imageFor("-- MariaDB dump 10.19  Distrib 10.11.8-MariaDB"), MARIADB_IMAGE);
  assert.equal(
    imageFor("/*M!999999\\- enable the sandbox mode */\n-- MariaDB dump"),
    MARIADB_IMAGE,
  );
  assert.equal(imageFor("-- MySQL dump 10.13  Distrib 8.0.40"), MYSQL_IMAGE);
  assert.equal(detectPrefix(["gq_options", "gq_posts", "gq_users", "gq_2_options"]), "gq_");
  assert.equal(detectPrefix(["other_table"]), null);
  assert.equal(
    databaseError("ERROR 1146 (42S02) at line 9: Table 'x.y' doesn't exist"),
    "ERROR 1146 (42S02)",
  );
  assert.equal(databaseError("Killed"), "no error code");
});
