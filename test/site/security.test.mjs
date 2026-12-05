// gq site check's security area, its parts alone: what makes WordPress's keys
// and salts weak (names and lengths only), how the database user's grants are
// stripped on the server and judged, which rate-limiting rule counts as the
// sign-in's, which URLs count as a Discord webhook, and the alert's message. The checks through run() are in
// commands.test.mjs and commerce-readiness.test.mjs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { loginRule, loginRuleIn } from "../../src/cloudflare/cms-edge.mjs";
import {
  grantLines,
  grantProblems,
  grantsSection,
  isDiscordWebhookUrl,
  parseGrant,
  saltProblems,
  securityAlertMessage,
  WORDPRESS_PRIVILEGES,
  WP_SALTS,
} from "../../src/site/security.mjs";

const STRONG = "x".repeat(32);

function envText(values) {
  return Object.entries(values)
    .map(([name, value]) => `${name}='${value}'`)
    .join("\n");
}

test("every key and salt set, real and 32+ characters has no problem", () => {
  assert.deepEqual(saltProblems(envText(Object.fromEntries(WP_SALTS.map((n) => [n, STRONG])))), []);
});

test("each weak key or salt is named with its length, never its value", () => {
  const values = Object.fromEntries(WP_SALTS.map((name) => [name, STRONG]));
  values.AUTH_KEY = "replace-me";
  values.SECURE_AUTH_KEY = "   ";
  values.NONCE_SALT = "y".repeat(31);
  delete values.LOGGED_IN_SALT;

  const problems = saltProblems(envText(values));

  assert.deepEqual(problems, [
    "AUTH_KEY is still the template's placeholder",
    "SECURE_AUTH_KEY is missing",
    "LOGGED_IN_SALT is missing",
    "NONCE_SALT has 31 characters",
  ]);
  assert.ok(!problems.join(" ").includes("yyyy"));
});

test("only an https Discord webhook path counts as the webhook", () => {
  for (const url of [
    "https://discord.com/api/webhooks/123/abc-DEF_9",
    "https://discordapp.com/api/webhooks/123/abc",
    "https://discord.com/api/v10/webhooks/123/abc",
  ]) {
    assert.ok(isDiscordWebhookUrl(url), url);
  }
  for (const url of [
    "http://discord.com/api/webhooks/123/abc",
    "https://discord.com.evil.test/api/webhooks/123/abc",
    "https://discord.com/api/webhooks/123",
    "https://example.test/api/webhooks/123/abc",
    "not a url",
    "",
  ]) {
    assert.ok(!isDiscordWebhookUrl(url), url);
  }
});

test("the alert names the Site and each failed check, pings nobody and fits Discord", () => {
  const ops = { project: "acme", domains: { admin: "cms.acme.test" } };
  const message = securityAlertMessage(ops, [
    { name: "wp-salts", detail: "AUTH_KEY is missing (values not shown) @everyone" },
  ]);
  assert.equal(
    message.content,
    [
      "**Security check failed: acme (cms.acme.test)**",
      "- wp-salts: AUTH_KEY is missing (values not shown) @everyone",
      "Run `pnpm site:check` in the Site for the fix.",
    ].join("\n"),
  );
  assert.deepEqual(message.allowed_mentions, { parse: [] });

  const long = securityAlertMessage(ops, [{ name: "wp-salts", detail: "z".repeat(5000) }]);
  assert.equal(long.content.length, 2000);
});

// --- the database user's grants ----------------------------------------------

// What the grants script's sed leaves of each line SHOW GRANTS prints, run
// here with bash and sed as on the server (wp db query stood in for by printf).
function stripOnServer(lines) {
  const script = grantsSection().replace(
    /wp db query '[^']*' --skip-column-names 2>\/dev\/null/u,
    `printf '%s\\n' ${lines.map((line) => `'${line.replaceAll("'", "'\\''")}'`).join(" ")}`,
  );
  const result = spawnSync("bash", ["-c", `set -uo pipefail\n${script}`], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return { output: result.stdout, lines: grantLines(result.stdout) };
}

const HASH = "*2470C0C06DEE42FD1618BB99005ADCA2EC9D1E19";

test("the server strips every grant to its privileges and target: no user, host or hash leaves it", () => {
  const { output, lines } = stripOnServer([
    `GRANT USAGE ON *.* TO \`fixture\`@\`localhost\` IDENTIFIED BY PASSWORD '${HASH}'`,
    "GRANT ALL PRIVILEGES ON `fixture`.* TO `fixture`@`localhost`",
    `GRANT ALL PRIVILEGES ON *.* TO 'root'@'localhost' IDENTIFIED BY PASSWORD '${HASH}' WITH GRANT OPTION`,
    "GRANT SELECT (ID, post_title), UPDATE ON `fixture`.`wp_posts` TO 'fixture'@'%'",
    "GRANT EXECUTE ON PROCEDURE `fixture`.`tidy` TO 'fixture'@'%'",
    "GRANT `admin_role`@`%` TO `fixture`@`localhost`",
    "something else entirely",
  ]);
  assert.deepEqual(lines, [
    "GRANT USAGE ON *.*",
    "GRANT ALL PRIVILEGES ON `fixture`.*",
    "GRANT ALL PRIVILEGES ON *.* WITH GRANT OPTION",
    "GRANT SELECT (ID, post_title), UPDATE ON `fixture`.`wp_posts`",
    "GRANT EXECUTE ON PROCEDURE `fixture`.`tidy`",
    "GRANT ROLE",
    "UNKNOWN",
  ]);
  for (const secret of [HASH, "localhost", "root", "IDENTIFIED", "admin_role"]) {
    assert.ok(!output.includes(secret), secret);
  }
});

test("the grants part only reads: it runs SHOW GRANTS and nothing that writes", () => {
  const script = grantsSection();
  assert.match(script, /wp db query 'SHOW GRANTS FOR CURRENT_USER\(\)'/u);
  assert.doesNotMatch(script, /\b(?:REVOKE|INSERT INTO|UPDATE |DELETE FROM|DROP|FLUSH|mysql)\b/u);
});

test("grants WP-CLI can't list are reported as failed, never as an empty list", () => {
  const script = grantsSection().replace(/wp db query '[^']*' --skip-column-names/u, "false");
  const result = spawnSync("bash", ["-c", `set -uo pipefail\n${script}`], { encoding: "utf8" });
  assert.equal(result.stdout, "GQ_DB_GRANTS=failed\n");
  assert.equal(grantLines(result.stdout), null);
});

test("grants of WordPress's privileges on its own database have no problem", () => {
  const { fail, warn, own } = grantProblems(
    [
      "GRANT USAGE ON *.*",
      "GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, ALTER, INDEX, LOCK TABLES ON `site\\_db`.*",
    ],
    "site_db",
  );
  assert.deepEqual(fail, []);
  assert.deepEqual(warn, []);
  assert.deepEqual(own, [...WORDPRESS_PRIVILEGES, "LOCK TABLES"]);
});

test("global privileges, other databases, grant option and PROXY fail; ALL on its own warns", () => {
  const { fail, warn } = grantProblems(
    [
      "GRANT FILE, SUPER ON *.*",
      "GRANT SELECT ON `other`.*",
      "GRANT SELECT ON `%`.*",
      "GRANT ALL PRIVILEGES ON `site`.* WITH GRANT OPTION",
      "GRANT PROXY ON ''@''",
      "GRANT ROLE",
    ],
    "site",
  );
  assert.deepEqual(fail, [
    "global FILE, SUPER on *.*",
    "SELECT on another database, `other`.*",
    "SELECT on another database, `%`.*",
    "WITH GRANT OPTION on `site`.*",
    "PROXY on ''@''",
  ]);
  assert.deepEqual(warn, [
    "it is granted a role, whose privileges gq doesn't read",
    "ALL PRIVILEGES on site, more than WordPress needs",
  ]);
});

test("a grant line is read as privileges, target and database", () => {
  assert.deepEqual(parseGrant("GRANT SELECT (a, b), UPDATE ON `db`.`t`"), {
    privileges: ["SELECT", "UPDATE"],
    target: "`db`.`t`",
    database: "db",
    global: false,
    grantOption: false,
  });
  assert.equal(parseGrant("GRANT ALL ON *.* WITH GRANT OPTION").global, true);
  assert.deepEqual(parseGrant("GRANT ROLE"), { opaque: "GRANT ROLE" });
});

test("output without both markers lists no grants", () => {
  assert.equal(grantLines("GQ_DB_GRANTS=begin\nGRANT USAGE ON *.*\n"), null);
  assert.deepEqual(
    grantLines("noise\nGQ_DB_GRANTS=begin\nWarning: x\nGRANT USAGE ON *.*\nGQ_DB_GRANTS=end\n"),
    ["GRANT USAGE ON *.*"],
  );
});

// --- the CMS's edge -------------------------------------------------------------

test("the sign-in rule counts per IP on every plan, longer on a paid one", () => {
  const free = loginRule("free");
  assert.equal(
    free.expression,
    '(http.request.uri.path in {"/wp-login.php" "/wp/wp-login.php" "/xmlrpc.php" "/wp/xmlrpc.php"})',
  );
  assert.deepEqual(free.ratelimit, {
    characteristics: ["cf.colo.id", "ip.src"],
    period: 10,
    requests_per_period: 5,
    mitigation_timeout: 10,
  });
  assert.equal(loginRule(undefined).ratelimit.period, 10);
  assert.deepEqual(loginRule("pro").ratelimit, {
    characteristics: ["cf.colo.id", "ip.src"],
    period: 60,
    requests_per_period: 10,
    mitigation_timeout: 600,
  });
});

test("any enabled rate-limiting rule on wp-login.php counts, ours first", () => {
  const ours = { id: "a", ...loginRule("free") };
  const manual = {
    id: "b",
    expression: '(http.request.uri.path eq "/wp/wp-login.php")',
    ratelimit: { period: 60 },
  };
  assert.equal(loginRuleIn({ rules: [manual, ours] }), ours);
  assert.equal(loginRuleIn({ rules: [manual] }), manual);
  assert.equal(loginRuleIn({ rules: [{ ...ours, enabled: false }] }), null);
  assert.equal(
    loginRuleIn({
      rules: [{ id: "c", expression: '(http.request.uri.path eq "/api")', ratelimit: {} }],
    }),
    null,
  );
  assert.equal(loginRuleIn(null), null);
});
