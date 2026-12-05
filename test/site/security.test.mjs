// gq site check's security area, its parts alone: what makes WordPress's keys
// and salts weak (names and lengths only), which URLs count as a Discord
// webhook, and the alert's message. The checks through run() are in
// commands.test.mjs and commerce-readiness.test.mjs.
import assert from "node:assert/strict";
import test from "node:test";

import {
  isDiscordWebhookUrl,
  saltProblems,
  securityAlertMessage,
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
