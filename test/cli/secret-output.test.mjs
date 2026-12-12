// The output backstop (src/cli/secret-output.mjs): every secret value a run
// has read or made is replaced in whatever it writes to stdout or stderr,
// raw or JSON-escaped, whatever surrounds it.
import assert from "node:assert/strict";
import test from "node:test";
import {
  isPublicSettingName,
  redactKnownSecrets,
  redactingStream,
  registerEnvironmentSecrets,
  registerSecret,
  withSecretScope,
} from "../../src/cli/secret-output.mjs";

function sink() {
  const chunks = [];
  return {
    write: (chunk) => chunks.push(String(chunk)) && true,
    text: () => chunks.join(""),
    isTTY: false,
  };
}

test("a registered secret never reaches the stream, raw or JSON-escaped, in any surrounding text", async () => {
  const seed = 'seed+/with"quote\\0123456789==';
  let state = 7;
  const random = (n) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state % n;
  };
  const pieces = [..."=;:,()'\"` \t\r\n\u2028\u00a0", "MODE=", "[", "]"];
  const noise = () =>
    Array.from({ length: random(10) }, () => pieces[random(pieces.length)]).join("");

  await withSecretScope(async () => {
    const out = sink();
    const stream = redactingStream(out);
    registerSecret(seed);
    for (let run = 0; run < 300; run += 1) {
      const form = random(2) === 0 ? seed : JSON.stringify(seed).slice(1, -1);
      stream.write(`${noise()}${form}${noise()}\n`);
    }
    assert.ok(!out.text().includes(seed));
    assert.ok(!out.text().includes(JSON.stringify(seed).slice(1, -1)));
    assert.match(out.text(), /\[redacted\]/u);
  });
});

test("short values aren't registered, and nothing is masked outside a run's scope", async () => {
  const out = sink();
  const stream = redactingStream(out);
  await withSecretScope(async () => {
    registerSecret("ops");
    stream.write("ops is fine\n");
  });
  registerSecret("outside-any-scope-0123456789");
  stream.write("outside-any-scope-0123456789\n");
  assert.equal(out.text(), "ops is fine\noutside-any-scope-0123456789\n");
});

test("only configuration named as such is left out of the registry", () => {
  for (const name of ["GQ_CI_BROKER_URL", "GQ_CI_GITHUB_APP_ID", "GQ_CI_GITHUB_APP_SLUG"]) {
    assert.ok(isPublicSettingName(name), name);
  }
  for (const name of [
    "GQ_TELEMETRY_PRIVATE_KEY",
    "GQ_TELEMETRY_STAGING_REGISTRY_CLIENT_ID",
    "GQ_TELEMETRY_STAGING_REGISTRY_CLIENT_SECRET",
    "GQ_TELEMETRY_PRODUCTION_REGISTRY_CLIENT_ID",
    "GQ_TELEMETRY_PRODUCTION_REGISTRY_CLIENT_SECRET",
    "SOME_SERVICE_ID",
    "COMPOSER_AUTH",
    "GITHUB_PACKAGES_TOKEN",
    "SOMETHING_NEW",
  ]) {
    assert.ok(!isPublicSettingName(name), name);
  }
});

test("byte chunks are masked like strings", async () => {
  await withSecretScope(async () => {
    const out = sink();
    registerSecret("bytes-secret-0123456789");
    redactingStream(out).write(new TextEncoder().encode("a bytes-secret-0123456789 b\n"));
    assert.equal(out.text(), "a [redacted] b\n");
  });
});

test("a run's credentials from its environment are registered, and nothing else in it", async () => {
  await withSecretScope(async () => {
    registerEnvironmentSecrets({
      PLOI_API_TOKEN: "ploi-token-0123456789",
      GETQUICK_STOREFRONT_PROXY_SECRET: "proxy-secret-0123456789",
      COMPOSER_AUTH: '{"http-basic":{"x":{"password":"pw-0123456789"}}}',
      HOME: "/home/someone-0123456789",
      GQ_CI_BROKER_URL: "https://broker.example.test",
    });
    assert.equal(
      redactKnownSecrets(
        "ploi-token-0123456789 proxy-secret-0123456789 /home/someone-0123456789 https://broker.example.test",
      ),
      "[redacted] [redacted] /home/someone-0123456789 https://broker.example.test",
    );
  });
});

test("a credential-named variable holding a path (SSH_AUTH_SOCK) isn't registered", async () => {
  await withSecretScope(async () => {
    registerEnvironmentSecrets({
      SSH_AUTH_SOCK: "/run/user/1000/gcr/ssh-agent",
      GOOGLE_APPLICATION_CREDENTIALS: "~/keys/service-account.json",
    });
    assert.equal(
      redactKnownSecrets("/run/user/1000/gcr/ssh-agent ~/keys/service-account.json"),
      "/run/user/1000/gcr/ssh-agent ~/keys/service-account.json",
    );
  });
});

test("a secret split across two writes never reaches the stream, and output without one isn't held", async () => {
  const seed = "split-secret-0123456789";
  await withSecretScope(async () => {
    const out = sink();
    const stream = redactingStream(out);
    stream.write("Run it? ");
    assert.equal(out.text(), "Run it? ", "nothing registered: written at once");
    registerSecret(seed);
    stream.write(`before ${seed.slice(0, 9)}`);
    stream.write(`${seed.slice(9)} after\n`);
    stream.flushRedacted();
    assert.ok(!out.text().includes(seed));
    assert.equal(out.text(), "Run it? before [redacted] after\n");
  });
});

test("a write held back entirely still calls its callback", async () => {
  await withSecretScope(async () => {
    const out = sink();
    registerSecret("callback-secret-0123456789");
    let called = false;
    redactingStream(out).write("callback-", () => {
      called = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(called);
  });
});

test("a secret that ends with its own beginning never leaks across two writes", async () => {
  const seed = "abab12ab-0123456789ab";
  await withSecretScope(async () => {
    const out = sink();
    const stream = redactingStream(out);
    registerSecret(seed);
    stream.write(`Q ${seed}`);
    stream.write("\n");
    stream.flushRedacted();
    assert.equal(out.text(), "Q [redacted]\n");
  });
});

test("nested and overlapping secrets never leak a part across writes", async () => {
  await withSecretScope(async () => {
    const out = sink();
    const stream = redactingStream(out);
    registerSecret("0123456789ABCDEFGH");
    registerSecret("456789ABCDEF");
    registerSecret("CDEFGHIJKLMNOPQR");
    stream.write("x 0123456789ABCDEFG");
    stream.write("H y CDEFGHIJ");
    stream.write("KLMNOPQR z\n");
    stream.flushRedacted();
    for (const part of ["0123", "GH", "IJKL", "MNOPQR", "456789"]) {
      assert.ok(!out.text().includes(part), part);
    }
    assert.equal(out.text(), "x [redacted] y [redacted] z\n");
  });
});
