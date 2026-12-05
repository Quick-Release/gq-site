// `gq db restore-test`: proves the Site's newest scheduled database backup
// restores (gq-platform ADR 0017), and records that it did.
//
//   1. find the newest dump under r2://<backups.bucket>/<prefix><database>/
//      (or --backup <key>) and download it into a private temporary
//      directory; check its size and SHA-256 against the manifest the server
//      uploaded beside it, and that it decompresses
//   2. start a disposable database in Docker (MySQL 8.4, or MariaDB 11.4 for
//      a MariaDB dump; --image picks another), with no published port and an
//      anonymous volume, and import the dump into it
//   3. check it is a WordPress database: the prefix's core tables exist, the
//      options hold siteurl and home, and there is at least one user
//   4. remove the container and the files, whatever happened
//   5. record the result in r2://<backups.bucket>/restore-tests/<database>/
//      <UTC time>.json: when, which backup (key, size, checksum), the image,
//      table and row counts, the outcome and, when it failed, why
//
// Nothing here reaches the live database or the local DDEV one. Only counts
// and names are printed and recorded, never a row; a database error is
// recorded by its code, never its message, which can quote the dump.
//
//   gq db restore-test [--backup <key>] [--image <image>]

import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { createGunzip } from "node:zlib";

import { createReporter } from "../cli/reporter.mjs";
import { VERSION } from "../version.mjs";
import { timestamp } from "./sync.mjs";
import { backupsClient, backupsConfig, latestBackup, manifestKey } from "./backups.mjs";

export const MYSQL_IMAGE = "mysql:8.4";
export const MARIADB_IMAGE = "mariadb:11.4";
const DATABASE = "restore_test";

/** WordPress's core tables, each under the table prefix. */
export const CORE_TABLES = Object.freeze([
  "options",
  "posts",
  "postmeta",
  "users",
  "usermeta",
  "terms",
  "term_taxonomy",
  "term_relationships",
  "comments",
]);

/**
 * The image for a dump that starts with `header` (its dump tool's banner,
 * and MariaDB's sandbox-mode line, which MySQL's client refuses).
 */
export function imageFor(header) {
  return /mariadb|^\/\*M!/imu.test(header ?? "") ? MARIADB_IMAGE : MYSQL_IMAGE;
}

/** The database client in `image`: MariaDB 11's images have no `mysql`. */
export function clientFor(image) {
  return /mariadb/iu.test(image) ? "mariadb" : "mysql";
}

/**
 * The table prefix of a WordPress database from its table names: the one
 * whose `options`, `posts` and `users` tables all exist (the shortest, when
 * a multisite has several). Null when there is none.
 */
export function detectPrefix(tables) {
  const names = new Set(tables);
  const candidates = tables
    .filter((table) => table.endsWith("options"))
    .map((table) => table.slice(0, -"options".length))
    .filter((prefix) => names.has(`${prefix}posts`) && names.has(`${prefix}users`));
  candidates.sort((a, b) => a.length - b.length);
  return candidates[0] ?? null;
}

/** A database error's code and SQL state, never its message (which can quote the dump). */
export function databaseError(stderr) {
  const match = /ERROR (\d+) \(([0-9A-Z]+)\)/u.exec(stderr ?? "");
  return match ? `ERROR ${match[1]} (${match[2]})` : "no error code";
}

/** Where a restore test started at `date` is recorded. */
export function restoreRecordKey(config, date) {
  return `${config.restorePrefix}${timestamp(date)}.json`;
}

// `gq db restore-test [--backup <key>] [--image <image>]`. Resolves to an exit code.
export async function runRestoreTest({ context, parsed, env, fetch, exec, io, interactive }) {
  const ops = context.config;
  const config = backupsConfig(ops, ["backups.bucket", "ploi.database", "cloudflare.accountId"]);
  const r2 = backupsClient({ config, env: context.env, fetch });
  const ui = createReporter(io, interactive);
  ui.intro(`Database restore test · r2://${config.bucket}/${config.objectPrefix}`);

  const docker = await exec("docker", ["version", "--format", "{{.Server.Version}}"], { env });
  if (docker.code !== 0) {
    throw new Error("Docker is required and must be running (DDEV's Docker will do).");
  }

  let backup;
  if (parsed.backup) {
    if (!parsed.backup.startsWith(config.objectPrefix) || !parsed.backup.endsWith(".sql.gz")) {
      throw new Error(`--backup must be a .sql.gz key under ${config.objectPrefix}.`);
    }
    const listed = await r2.list(parsed.backup);
    backup = listed.find(({ key }) => key === parsed.backup);
    if (!backup) throw new Error(`There is no backup ${parsed.backup}.`);
  } else {
    backup = latestBackup(await r2.list(config.objectPrefix));
    if (!backup) {
      throw new Error(
        `There is no backup under r2://${config.bucket}/${config.objectPrefix}; gq site check says why.`,
      );
    }
  }

  const started = new Date();
  const record = {
    testedAt: started.toISOString(),
    gq: VERSION,
    backup: {
      key: backup.key,
      uploadedAt: backup.lastModified.toISOString(),
      bytes: backup.size,
    },
  };
  const container = `gq-restore-test-${randomBytes(6).toString("hex")}`;
  let workDir;
  let containerStarted = false;
  const step = ui.spinner();
  try {
    step.start(`Downloading ${backup.key}`);
    workDir = await mkdtemp(join(tmpdir(), `${ops.project ?? "gq"}-restore-test-`));
    const dumpPath = join(workDir, "backup.sql.gz");
    const sqlPath = join(workDir, "backup.sql");
    const response = await r2.get(backup.key);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(dumpPath, { mode: 0o600 }));
    const sha256 = await sha256File(dumpPath);
    const manifest = await readManifest(r2, backup.key);
    record.backup.sha256 = sha256;
    if (manifest) {
      if (manifest.bytes !== backup.size || manifest.sha256 !== sha256) {
        throw new Error("the backup doesn't match the size and SHA-256 its manifest records");
      }
      record.backup.verified = "manifest";
      record.backup.wordpress = manifest.wordpress;
    } else {
      record.backup.verified = "none: no manifest beside it";
    }
    try {
      await pipeline(
        createReadStream(dumpPath),
        createGunzip(),
        createWriteStream(sqlPath, { mode: 0o600 }),
      );
    } catch {
      throw new Error("the backup doesn't decompress (it isn't a whole gzip file)");
    }
    step.stop(`Downloaded and checked ${backup.key}${manifest ? " against its manifest" : ""}`);

    const image = parsed.image ?? imageFor(await dumpHeader(sqlPath));
    const client = clientFor(image);
    record.image = image;
    step.start(`Starting a disposable ${image}`);
    const run = await exec(
      "docker",
      [
        "run",
        "--detach",
        "--rm",
        "--name",
        container,
        "--env",
        "MYSQL_ALLOW_EMPTY_PASSWORD=yes",
        "--env",
        "MARIADB_ALLOW_EMPTY_ROOT_PASSWORD=yes",
        "--env",
        `MYSQL_DATABASE=${DATABASE}`,
        "--env",
        `MARIADB_DATABASE=${DATABASE}`,
        image,
      ],
      { env },
    );
    if (run.code !== 0) throw new Error(`docker couldn't start ${image}`);
    containerStarted = true;
    // Only the final server listens on TCP; the entrypoint's setup one doesn't.
    const sql = (statement) =>
      exec(
        "docker",
        [
          "exec",
          container,
          client,
          "-uroot",
          "-h127.0.0.1",
          "--protocol=tcp",
          "-N",
          "-B",
          "-e",
          statement,
          DATABASE,
        ],
        { env },
      );
    await waitForDatabase(sql, { image });
    step.stop(`${image} is up`);

    step.start("Importing the backup");
    const copied = await exec("docker", ["cp", sqlPath, `${container}:/tmp/backup.sql`], { env });
    if (copied.code !== 0) throw new Error("docker couldn't copy the backup into the container");
    await rm(sqlPath, { force: true });
    const importStarted = Date.now();
    const imported = await exec(
      "docker",
      [
        "exec",
        container,
        "sh",
        "-c",
        `${client} -uroot -h127.0.0.1 --protocol=tcp ${DATABASE} < /tmp/backup.sql`,
      ],
      { env },
    );
    if (imported.code !== 0) {
      throw new Error(`the import failed: ${databaseError(imported.stderr)}`);
    }
    record.importSeconds = Math.round((Date.now() - importStarted) / 1000);
    step.stop(`Imported in ${record.importSeconds} s`);

    step.start("Checking the restored database");
    const checks = await verifyDatabase(sql, manifest?.prefix);
    Object.assign(record, { database: checks });
    step.stop(
      `${checks.tables} tables; prefix ${checks.prefix}: ${checks.posts} posts, ${checks.users} users, siteurl and home set`,
    );
    record.outcome = "passed";
  } catch (error) {
    step.error("Restore test failed");
    record.outcome = "failed";
    record.failure = error.message.split("\n")[0];
  } finally {
    if (containerStarted) await exec("docker", ["rm", "--force", "--volumes", container], { env });
    if (workDir) await rm(workDir, { recursive: true, force: true });
  }

  record.durationSeconds = Math.round((Date.now() - started.getTime()) / 1000);
  const recordKey = restoreRecordKey(config, started);
  await r2.put(recordKey, `${JSON.stringify(record, null, 2)}\n`, "application/json");
  if (record.outcome === "passed") {
    ui.outro(`Passed. Recorded in r2://${config.bucket}/${recordKey}`);
    return 0;
  }
  ui.error(`Failed: ${record.failure}. Recorded in r2://${config.bucket}/${recordKey}`);
  return 1;
}

async function readManifest(r2, dumpKey) {
  const key = manifestKey(dumpKey);
  if (!(await r2.exists(key))) return null;
  try {
    return await (await r2.get(key)).json();
  } catch {
    throw new Error(`the manifest ${key} isn't JSON`);
  }
}

// Polls `SELECT 1` until the server answers over TCP, for up to two minutes.
async function waitForDatabase(sql, { image, timeoutMs = 120_000, pollMs = 2000 }) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if ((await sql("SELECT 1")).code === 0) return;
    if (Date.now() >= deadline) {
      throw new Error(`${image} didn't accept connections within ${timeoutMs / 1000} s`);
    }
    await sleep(pollMs);
  }
}

/**
 * Checks the restored database is a WordPress one. Resolves to counts only
 * (tables, posts, users) and the prefix; throws saying what's missing.
 */
export async function verifyDatabase(sql, manifestPrefix) {
  const query = async (statement) => {
    const result = await sql(statement);
    if (result.code !== 0) throw new Error(`a check query failed: ${databaseError(result.stderr)}`);
    return result.stdout.trim();
  };
  const tables = (
    await query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = '${DATABASE}'`,
    )
  )
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (tables.length === 0) throw new Error("the restored database has no tables");
  const prefix = manifestPrefix ?? detectPrefix(tables);
  if (prefix === null || !/^[A-Za-z0-9_]+$/u.test(prefix)) {
    throw new Error("the restored database has no WordPress tables (options, posts and users)");
  }
  const missing = CORE_TABLES.filter((table) => !tables.includes(`${prefix}${table}`));
  if (missing.length > 0) {
    throw new Error(
      `the restored database lacks ${missing.map((table) => `${prefix}${table}`).join(", ")}`,
    );
  }
  const count = async (statement) => Number(await query(statement));
  const urls = await count(
    `SELECT COUNT(*) FROM \`${prefix}options\` WHERE option_name IN ('siteurl', 'home') AND option_value <> ''`,
  );
  if (urls !== 2) throw new Error("the restored options lack siteurl or home");
  const users = await count(`SELECT COUNT(*) FROM \`${prefix}users\``);
  if (!(users > 0)) throw new Error("the restored database has no users");
  const posts = await count(`SELECT COUNT(*) FROM \`${prefix}posts\``);
  return { prefix, tables: tables.length, posts, users };
}

// The dump's first lines: its dump tool's banner, before any table.
async function dumpHeader(path) {
  const file = await open(path);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(512), 0, 512, 0);
    return buffer.subarray(0, bytesRead).toString("utf8").split("\n").slice(0, 3).join("\n");
  } finally {
    await file.close();
  }
}

async function sha256File(path) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}
