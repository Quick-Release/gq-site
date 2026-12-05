// Scheduled database backups (gq-platform ADR 0017), their parts alone:
// gq.ops.json's settings, the separate bucket, the operators' key and its
// fallback, the lifecycle rule, the daily crontab, and the server's backup
// script itself, run for real with WP-CLI and curl faked and PHP signing
// (skipped where PHP isn't installed). The commands are tested at run() in
// test/cloudflare, test/ploi, test/site and restore-test.test.mjs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import { AwsClient } from "aws4fetch";

import {
  backupExpiryRule,
  backupsConfig,
  backupsCredentials,
  latestBackup,
  manifestKey,
  sharedBucketProblem,
  withExpiryRule,
} from "../../src/db/backups.mjs";
import { assertExportOnly } from "../../src/db/sync.mjs";
import { backupCrontab, backupFrequency } from "../../src/ploi/crontabs.mjs";

const SCRIPT = fileURLToPath(
  new URL("../../blueprint/templates/deploy/ploi/db-backup.sh", import.meta.url),
);

test("backups default to db/<database>/ and 30 days, and name what's missing", () => {
  const config = backupsConfig({
    backups: { bucket: "acme-db-backups" },
    ploi: { database: "acme_db" },
    cloudflare: { accountId: "a1" },
  });
  assert.equal(config.objectPrefix, "db/acme_db/");
  assert.equal(config.restorePrefix, "restore-tests/acme_db/");
  assert.equal(config.retentionDays, 30);
  assert.throws(
    () => backupsConfig({}, ["backups.bucket", "ploi.database"]),
    /gq.ops.json backups.bucket, ploi.database are required/u,
  );
});

test("the backups bucket must be one of its own", () => {
  const ops = {
    releases: { bucket: "acme-releases" },
    media: { bucket: "acme-media" },
    ci: { backupBucket: "acme-ci-backups" },
  };
  assert.equal(sharedBucketProblem({ ...ops, backups: { bucket: "acme-db-backups" } }), null);
  assert.match(
    sharedBucketProblem({ ...ops, backups: { bucket: "acme-releases" } }),
    /backups.bucket is releases.bucket \(acme-releases\)/u,
  );
  assert.match(
    sharedBucketProblem({ ...ops, backups: { bucket: "acme-ci-backups" } }),
    /ci.backupBucket/u,
  );
});

test("the operators' key is BACKUPS_R2_*, falling back to the releases bucket's while backups live there", () => {
  assert.deepEqual(
    backupsCredentials({
      BACKUPS_R2_ACCESS_KEY_ID: "b",
      BACKUPS_R2_SECRET_ACCESS_KEY: "bs",
      R2_ACCESS_KEY_ID: "r",
      R2_SECRET_ACCESS_KEY: "rs",
    }),
    { accessKeyId: "b", secretAccessKey: "bs", fallback: false },
  );
  assert.deepEqual(backupsCredentials({ R2_ACCESS_KEY_ID: "r", R2_SECRET_ACCESS_KEY: "rs" }), {
    accessKeyId: "r",
    secretAccessKey: "rs",
    fallback: true,
  });
  assert.equal(backupsCredentials({}), null);
});

test("the newest dump is picked by upload time, manifests and probes aside", () => {
  const at = (iso) => new Date(iso);
  const objects = [
    { key: "db/x/a.sql.gz", lastModified: at("2026-12-01T02:00:00Z") },
    { key: "db/x/b.sql.gz", lastModified: at("2026-12-03T02:00:00Z") },
    { key: "db/x/b.json", lastModified: at("2026-12-04T02:00:00Z") },
    { key: "db/x/.gq-upload-check", lastModified: at("2026-12-05T02:00:00Z") },
  ];
  assert.equal(latestBackup(objects).key, "db/x/b.sql.gz");
  assert.equal(latestBackup([]), null);
  assert.equal(manifestKey("db/x/b.sql.gz"), "db/x/b.json");
});

test("the expiry rule is added, replaced when it changed, and left alone otherwise", () => {
  const config = { objectPrefix: "db/acme_db/", database: "acme_db", retentionDays: 30 };
  const rule = backupExpiryRule(config);
  assert.deepEqual(rule, {
    id: "gq-expire-db-backups-acme_db",
    enabled: true,
    conditions: { prefix: "db/acme_db/" },
    deleteObjectsTransition: { condition: { type: "Age", maxAge: 2_592_000 } },
  });
  const other = { id: "keep-me", enabled: true, conditions: { prefix: "" } };
  assert.deepEqual(withExpiryRule([other], rule), [other, rule]);
  assert.equal(withExpiryRule([other, rule], rule), null);
  const older = backupExpiryRule({ ...config, retentionDays: 7 });
  assert.deepEqual(withExpiryRule([older, other], rule), [other, rule]);
});

test("each Site backs up once a day at its own time between 01:00 and 04:59", () => {
  const times = new Set();
  for (const domain of ["cms.a.test", "cms.b.test", "admin.c.test", "admin.d.test"]) {
    const frequency = backupFrequency(domain);
    assert.equal(frequency, backupFrequency(domain), "the same Site, the same time");
    const [minute, hour, ...rest] = frequency.split(" ");
    assert.ok(Number(minute) >= 0 && Number(minute) < 60);
    assert.ok(Number(hour) >= 1 && Number(hour) <= 4);
    assert.deepEqual(rest, ["*", "*", "*"]);
    times.add(frequency);
  }
  assert.ok(times.size > 1, "Sites spread out");
  assert.throws(
    () => backupCrontab({ systemUser: "acme; rm -rf /", domain: "cms.a.test" }),
    /can't be used in a crontab/u,
  );
});

test("the server's backup script only exports and uploads", async () => {
  assertExportOnly(await readFile(SCRIPT, "utf8"));
});

// --- the server's backup script, run --------------------------------------------

const hasPhp = spawnSync("php", ["-v"]).status === 0;

const ACCOUNT = "0123456789abcdef0123456789abcdef";
const KEY_ID = "abcdefabcdefabcdefabcdefabcdef01";
const SECRET = "5".repeat(64);

// A Ploi site: its .env, apps/cms, a `wp` that answers what the script asks
// (and dumps a small SQL file), and a `curl` that keeps each upload with the
// URL it read from stdin (-K -), never from argv.
async function serverSite(env) {
  const root = await mkdtemp(join(tmpdir(), "gq-db-backup-"));
  const bin = join(root, "bin");
  const uploads = join(root, "uploads");
  await mkdir(join(root, "site/apps/cms"), { recursive: true });
  await mkdir(bin);
  await mkdir(uploads);
  await writeFile(join(root, "site/.env"), env);
  await writeFile(
    join(bin, "wp"),
    `#!/usr/bin/env bash
case "$*" in
  "db prefix") echo wp_ ;;
  "core version") echo 6.9.1 ;;
  "db export - --single-transaction --quick") printf -- '-- MySQL dump\\nCREATE TABLE wp_options (x int);\\n' ;;
  *) echo "unexpected wp $*" >&2; exit 1 ;;
esac
`,
  );
  await writeFile(
    join(bin, "curl"),
    `#!/usr/bin/env bash
upload=""
while [ $# -gt 0 ]; do
  case "$1" in
    -T) upload="$2"; shift ;;
    https://*) echo "a URL in argv" >&2; exit 9 ;;
  esac
  shift
done
url="$(sed -n 's/^url = "\\(.*\\)"$/\\1/p')"
count="$(ls "${uploads}" | grep -c "\\.body$")"
cp "$upload" "${uploads}/$count.body"
printf '%s' "$url" > "${uploads}/$count.url"
`,
  );
  await chmod(join(bin, "wp"), 0o755);
  await chmod(join(bin, "curl"), 0o755);
  const run = () =>
    spawnSync("bash", [SCRIPT], {
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        PLOI_SITE_PATH: join(root, "site"),
      },
      encoding: "utf8",
    });
  return { root, uploads, run };
}

const BACKUP_ENV = [
  "DB_NAME='acme'",
  `GQ_DB_BACKUP_R2_ACCESS_KEY_ID='${KEY_ID}'`,
  `GQ_DB_BACKUP_R2_SECRET_ACCESS_KEY='${SECRET}'`,
  `GQ_DB_BACKUP_R2_ENDPOINT='https://${ACCOUNT}.r2.cloudflarestorage.com'`,
  "GQ_DB_BACKUP_BUCKET='acme-db-backups'",
  "GQ_DB_BACKUP_PREFIX='db/acme_db/'",
  "",
].join("\n");

test(
  "the backup script uploads the dump and its manifest through URLs signed as R2 expects",
  { skip: !hasPhp && "PHP isn't installed" },
  async () => {
    const server = await serverSite(BACKUP_ENV);
    try {
      const result = server.run();
      assert.equal(result.status, 0, result.stderr);
      const marker =
        /^GQ_DB_BACKUP=success AT=\S+ KEY=(db\/acme_db\/\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ-[0-9a-f]{16}\.sql\.gz) BYTES=(\d+) SHA256=([0-9a-f]{64})$/mu.exec(
          result.stdout,
        );
      assert.ok(marker, result.stdout);
      const [, key, bytes, sha256] = marker;
      assert.equal((await readdir(server.uploads)).length, 4);

      const dump = await readFile(join(server.uploads, "0.body"));
      assert.equal(dump.length, Number(bytes));
      assert.match(gunzipSync(dump).toString(), /CREATE TABLE wp_options/u);
      const manifest = JSON.parse(await readFile(join(server.uploads, "1.body"), "utf8"));
      assert.deepEqual(
        { ...manifest, createdAt: undefined },
        {
          key,
          createdAt: undefined,
          bytes: Number(bytes),
          sha256,
          prefix: "wp_",
          wordpress: "6.9.1",
        },
      );

      // Each URL is the one aws4fetch signs for the same request and time.
      const client = new AwsClient({
        accessKeyId: KEY_ID,
        secretAccessKey: SECRET,
        service: "s3",
        region: "auto",
      });
      for (const [index, object] of [key, key.replace(/\.sql\.gz$/u, ".json")].entries()) {
        const url = new URL(await readFile(join(server.uploads, `${index}.url`), "utf8"));
        assert.equal(url.pathname, `/acme-db-backups/${object}`);
        const datetime = url.searchParams.get("X-Amz-Date");
        const expected = await client.sign(
          `https://${ACCOUNT}.r2.cloudflarestorage.com/acme-db-backups/${object}?X-Amz-Expires=900`,
          { method: "PUT", aws: { signQuery: true, datetime } },
        );
        assert.equal(
          url.searchParams.get("X-Amz-Signature"),
          new URL(expected.url).searchParams.get("X-Amz-Signature"),
        );
      }
      assert.ok(!result.stdout.includes(SECRET) && !result.stderr.includes(SECRET));
      assert.ok(!result.stdout.includes("X-Amz-Signature"));
    } finally {
      await rm(server.root, { recursive: true, force: true });
    }
  },
);

test(
  "the backup script uploads nothing without its settings, and names them, never a value",
  { skip: !hasPhp && "PHP isn't installed" },
  async () => {
    const server = await serverSite(
      BACKUP_ENV.replace(/^GQ_DB_BACKUP_BUCKET=.*$/mu, "").replace(SECRET, "not-hex"),
    );
    try {
      const result = server.run();
      assert.notEqual(result.status, 0);
      assert.match(
        result.stderr,
        /GQ_DB_BACKUP_R2_SECRET_ACCESS_KEY isn't what gq ploi backups writes; GQ_DB_BACKUP_BUCKET is missing \(values not shown\): run gq ploi backups\./u,
      );
      assert.match(result.stdout, /^GQ_DB_BACKUP=failed /mu);
      assert.ok(!result.stderr.includes("not-hex"));
      assert.deepEqual(await readdir(server.uploads), []);
    } finally {
      await rm(server.root, { recursive: true, force: true });
    }
  },
);
