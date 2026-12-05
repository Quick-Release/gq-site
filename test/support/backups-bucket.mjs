// An in-memory backups bucket (gq-platform ADR 0017) behind a recording
// fetch: S3 list, GET, HEAD and PUT on r2://fixture-db-backups, with only the
// operators' key accepted. `objects` maps a key to { body, lastModified }.

export const BACKUPS_BUCKET = "fixture-db-backups";

/** The gq.ops.json parts a Site with scheduled backups has. */
export const BACKUPS_OPS = Object.freeze({
  backups: { bucket: BACKUPS_BUCKET },
});

export const BACKUPS_SECRETS = Object.freeze({
  BACKUPS_R2_ACCESS_KEY_ID: "backups-key-id",
  BACKUPS_R2_SECRET_ACCESS_KEY: "backups-secret-value",
});

/** A bucket holding a backup `ageHours` old and a restore test that `outcome`, `testDays` ago. */
export function backupObjects({
  database = "fixture_db",
  ageHours = 3,
  testDays = 5,
  outcome = "passed",
  now = Date.now(),
} = {}) {
  const at = (ms) => new Date(now - ms).toISOString();
  const key = `db/${database}/2026-12-04T02-17-00Z-0123456789abcdef.sql.gz`;
  const objects = new Map([
    [key, { body: "dump", lastModified: at(ageHours * 3_600_000) }],
    [key.replace(/\.sql\.gz$/u, ".json"), { body: "{}", lastModified: at(ageHours * 3_600_000) }],
  ]);
  if (outcome) {
    objects.set(`restore-tests/${database}/2026-11-30T10-00-00Z.json`, {
      body: JSON.stringify({
        outcome,
        backup: { key },
        ...(outcome === "failed" ? { failure: "the import failed: ERROR 1064 (42000)" } : {}),
      }),
      lastModified: at(testDays * 86_400_000),
    });
  }
  return objects;
}

function escapeXml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * The response to an R2 request for the backups bucket, or undefined when
 * `url` is about another bucket.
 */
export async function answerBackups({ method, url, headers, body }, objects) {
  const { pathname, searchParams } = new URL(url);
  if (!pathname.startsWith(`/${BACKUPS_BUCKET}`)) return undefined;
  const signed = headers.authorization ?? headers.Authorization ?? "";
  if (!signed.includes(`Credential=${BACKUPS_SECRETS.BACKUPS_R2_ACCESS_KEY_ID}/`)) {
    return new Response(null, { status: 403 });
  }
  const key = decodeURIComponent(pathname.slice(BACKUPS_BUCKET.length + 2));
  if (method === "GET" && !key) {
    const prefix = searchParams.get("prefix") ?? "";
    const contents = [...objects]
      .filter(([name]) => name.startsWith(prefix))
      .map(
        ([name, object]) =>
          `<Contents><Key>${escapeXml(name)}</Key><LastModified>${object.lastModified}</LastModified><Size>${object.body.length}</Size></Contents>`,
      )
      .join("");
    return new Response(
      `<ListBucketResult><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`,
      { headers: { "content-type": "application/xml" } },
    );
  }
  const stored = objects.get(key);
  if (method === "HEAD") return new Response(null, { status: stored ? 200 : 404 });
  if (method === "GET") return new Response(stored?.body ?? null, { status: stored ? 200 : 404 });
  if (method === "PUT") {
    const text = typeof body === "string" ? body : await new Response(body).text();
    objects.set(key, { body: text, lastModified: new Date().toISOString() });
    return new Response(null, { status: 200 });
  }
  return new Response(null, { status: 405 });
}
