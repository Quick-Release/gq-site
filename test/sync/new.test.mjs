// gq new's content site, driven through run(): the CMS and Frontend
// skeletons, env templates and workspace config it creates once, the
// provisioning steps it prints without running, the values it prompts for in
// a terminal (and names when it can't), and the secrets it never writes.
import assert from "node:assert/strict";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";

import { parseEnv } from "../../src/cli/env-files.mjs";
import { VERSION } from "../../src/version.mjs";
import { recordingExec, runGq, temporaryDirectory } from "../support/fixture-site.mjs";
import { newSite, readSite, snapshot } from "../support/generated-site.mjs";

const PLUGINS = [
  "gq-design",
  "gq-support",
  "wp-graphql",
  "wpgraphql-blocks",
  "s3-uploads",
  "simple-history",
  "cimo-image-optimizer",
  "safe-svg",
];

test("gq new writes a v1 manifest whose plugins are the ones the CMS skeleton installs", async () => {
  const site = await newSite();

  const manifest = JSON.parse(await readSite(site.root, "gq.ops.json"));
  assert.deepEqual(manifest.wordpress, { plugins: PLUGINS, locale: "en_US" });
  const composer = JSON.parse(await readSite(site.root, "apps/cms/composer.json"));
  for (const plugin of PLUGINS) {
    const installed = Object.keys(composer.require).some((name) => name.endsWith(`/${plugin}`));
    assert.ok(installed, plugin);
  }
  // Pinned exactly, in lockstep with its npm packages (ADR 0018, #93).
  assert.equal(composer.require["getquick/gq-design"], "0.10.6");
  assert.equal(composer.require["getquick/getquick-design"], undefined);
  assert.equal(composer.require["getquick/gq-config"], "0.4.3");
  assert.equal(composer.require["getquick/getquick-config"], undefined);
  assert.equal(composer.require["getquick/getquick-theme"], "0.6.2");
  // The deploy script activates exactly that list.
  assert.match(
    await readSite(site.root, "deploy/ploi/admin.sh"),
    new RegExp(`^ {2}for plugin in ${PLUGINS.join(" ")}; do$`, "mu"),
  );
});

test("gq new writes a workspace whose root scripts run the Frontend and the pinned gq", async () => {
  const site = await newSite();

  const root = JSON.parse(await readSite(site.root, "package.json"));
  assert.equal(root.name, "acme");
  assert.equal(root.private, true);
  assert.equal(root.scripts.check, "pnpm --filter @acme/frontend check");
  assert.equal(root.scripts.test, "pnpm --filter @acme/frontend test");
  assert.equal(root.scripts.verify, "gq verify");
  assert.equal(root.devDependencies["@getquick/site"], VERSION);
  assert.match(root.devDependencies.sigillo, /^\d+\.\d+\.\d+$/u);
  assert.equal(root.packageManager, "pnpm@12.6.0");
  assert.equal(await readSite(site.root, "VERSION"), `${root.version}\n`);

  const frontend = JSON.parse(await readSite(site.root, "apps/frontend/package.json"));
  assert.equal(frontend.name, "@acme/frontend");
  assert.equal(frontend.version, root.version);
  assert.equal(frontend.devDependencies.tailwindcss, "4.3.5");
  assert.equal(frontend.devDependencies["@tailwindcss/vite"], "4.3.5");
  const workspace = await readSite(site.root, "pnpm-workspace.yaml");
  for (const line of ['  - "apps/*"', '  - "infra"', '  - "infra/ci"']) {
    assert.ok(workspace.split("\n").includes(line), line);
  }
});

test("gq new writes CMS and Frontend skeletons named after the project", async () => {
  const site = await newSite();

  assert.match(await readSite(site.root, "apps/cms/.ddev/config.yaml"), /^name: acme-admin$/mu);
  assert.match(
    await readSite(site.root, "apps/frontend/.env.example"),
    /^PUBLIC_WORDPRESS_GRAPHQL_URL=https:\/\/acme-admin\.ddev\.site\/wp\/graphql$/mu,
  );
  assert.match(
    await readSite(site.root, "apps/cms/config/application.php"),
    /^Config::define\('GQ_CONTENT_SITE_ID', 'acme'\);$/mu,
  );
  for (const path of ["deploy/ploi/admin.d/10-theme.sh", "apps/cms/.ddev/commands/host/db-sync"]) {
    assert.equal((await lstat(join(site.root, path))).mode & 0o777, 0o755, path);
  }
});

test("gq new's env templates hold public configuration and placeholders only", async () => {
  const site = await newSite();

  const production = await readSite(site.root, "apps/cms/.env.production.example");
  assert.match(production, /^WP_HOME='https:\/\/<domains\.admin>'$/mu);
  assert.match(production, /^GRAPHQL_CORS_ORIGINS='https:\/\/<domains\.frontend>'$/mu);
  for (const [path, allowed] of [
    ["apps/cms/.env.production.example", /^(?:''|'replace-me'|'replace-with-a-strong-password')$/u],
    ["apps/cms/.env.example", /^(?:''|'db'|'acme-local-[a-z-]+')$/u],
    ["apps/frontend/.env.example", /^$/u],
  ]) {
    for (const [name, value] of envEntries(await readSite(site.root, path))) {
      if (/KEY|SECRET|TOKEN|PASSWORD|SALT|AUTH/u.test(name)) assert.match(value, allowed, name);
    }
  }
  assert.deepEqual(parseEnv(await readSite(site.root, "apps/cms/.env.example")), {
    DB_NAME: "db",
    DB_USER: "db",
    DB_PASSWORD: "db",
    DB_HOST: "db",
    DB_PREFIX: "wp_",
    WP_ENV: "development",
    WP_ENVIRONMENT_TYPE: "local",
    WP_HOME: "https://acme-admin.ddev.site",
    WP_SITEURL: "${WP_HOME}/wp",
    GRAPHQL_DEBUG: "true",
    GRAPHQL_CORS_ORIGINS: "http://localhost:4321,https://localhost:4321",
    GETQUICK_FRONTEND_URL: "http://localhost:4321",
    DISABLE_WP_CRON: "false",
    AUTH_KEY: "acme-local-auth-key",
    SECURE_AUTH_KEY: "acme-local-secure-auth-key",
    LOGGED_IN_KEY: "acme-local-logged-in-key",
    NONCE_KEY: "acme-local-nonce-key",
    AUTH_SALT: "acme-local-auth-salt",
    SECURE_AUTH_SALT: "acme-local-secure-auth-salt",
    LOGGED_IN_SALT: "acme-local-logged-in-salt",
    NONCE_SALT: "acme-local-nonce-salt",
  });
  assert.deepEqual(parseEnv(await readSite(site.root, "apps/frontend/.env.example")), {
    PUBLIC_WORDPRESS_GRAPHQL_URL: "https://acme-admin.ddev.site/wp/graphql",
  });
});

test("gq new reads no secret, calls no provider and writes none of the environment", async () => {
  const parent = await temporaryDirectory();
  const secrets = {
    CLOUDFLARE_API_TOKEN: "cf-secret-0123456789",
    PLOI_API_TOKEN: "ploi-secret-0123456789",
    COMPOSER_AUTH: '{"http-basic":{"proxy.composer.getquick.io":{"password":"pw-0123456789"}}}',
    SIGILLO_TOKEN: "sigillo-secret-0123456789",
  };

  const result = await runGq(["new", "acme", "--project", "acme", "--variant", "content"], {
    cwd: parent,
    env: secrets,
  });

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.fetch.requests, []);
  assert.deepEqual(
    result.exec.calls.map(({ command, args }) => [command, ...args]),
    [["git", "init", "--quiet"]],
  );
  const root = join(parent, "acme");
  for (const [path, { content = "" }] of Object.entries(await snapshot(root))) {
    for (const [name, value] of Object.entries(secrets)) {
      assert.ok(!content.includes(value), `${path} holds ${name}`);
    }
  }
});

test("a fresh content Site generates both local env files without copying injected credentials", async () => {
  const site = await newSite();
  const exec = recordingExec();
  const result = await runGq(["setup", "--no-ddev"], {
    cwd: site.root,
    env: {
      COMPOSER_AUTH: "private-registry-login",
      DB_PASSWORD: "private-server-password",
      AUTH_KEY: "private-production-key",
    },
    exec,
  });
  assert.equal(result.code, 0, result.stderr);
  for (const app of ["cms", "frontend"]) {
    const generated = await readSite(site.root, `apps/${app}/.env`);
    assert.equal(generated, await readSite(site.root, `apps/${app}/.env.example`));
    assert.doesNotMatch(
      generated,
      /private-registry-login|private-server-password|private-production-key/u,
    );
  }
  assert.equal(parseEnv(await readSite(site.root, "apps/cms/.env")).DB_PASSWORD, "db");
});

test("gq new prints the provisioning sequence and runs none of it", async () => {
  const parent = await temporaryDirectory();

  const result = await runGq(["new", "acme", "--project", "acme", "--variant", "content"], {
    cwd: parent,
  });

  assert.equal(result.code, 0, result.stderr);
  const next = result.stdout.slice(result.stdout.indexOf("\nNext,"));
  assert.equal(
    next,
    [
      "",
      "Next, provision acme with the existing commands (gq new ran none of them):",
      "  cd acme",
      "  pnpm install",
      "  # Fill in gq.ops.json (sigillo, domains, ploi, releases, media, backups,",
      "  # cloudflare, artifacts, ci, github), then regenerate the managed files.",
      "  # Leave github out to keep the code in Cloudflare Artifacts only:",
      "  pnpm exec gq sync",
      "  pnpm ploi:provision       # gq ploi provision",
      "  pnpm cf:deploy-token      # gq cloudflare deploy-token",
      "  pnpm cf:releases          # gq cloudflare releases",
      "  pnpm cf:media             # gq cloudflare media",
      "  pnpm ploi:media           # gq ploi media",
      "  pnpm ploi:fonts           # gq ploi fonts",
      "  pnpm cf:backups           # gq cloudflare backups",
      "  pnpm ploi:backups         # gq ploi backups",
      "  pnpm cf:ci                # gq cloudflare ci",
      "  pnpm github:setup         # gq github setup",
      "  pnpm git:artifacts setup  # or, without github: origin is Artifacts",
      "  pnpm frontend:secrets     # gq frontend secrets",
      "  pnpm ci:deploy            # gq ci deploy",
      "  pnpm ploi:events          # gq ploi events",
      "  # Release (pnpm push minor), install WordPress, then release again so the CMS",
      "  # deploy activates the plugins and theme and applies the event key. CI releases",
      "  # deploy the Frontend with its publication store. Then prepare the Site (until",
      "  # then its pages are a 503) and prove its uploads with a CMS check user:",
      "  pnpm frontend:refresh     # gq frontend refresh",
      "  pnpm media:check:upload   # gq media check --upload",
      "  # Ready only when every part holds: CMS schema, Frontend store and secrets,",
      "  # the CMS's scheduler reconciling, and independent media (exit 1 until then):",
      "  pnpm site:check           # gq site check",
      "",
    ].join("\n"),
  );
  assert.deepEqual(
    result.exec.calls.map(({ command }) => command),
    ["git"],
  );
});

test("gq new refuses a project name that can't name packages, Workers and DDEV", async () => {
  const parent = await temporaryDirectory();

  for (const project of ["Acme", "acme site", "-acme", "acme_site", "9acme"]) {
    const result = await runGq(["new", "acme", "--project", project, "--variant", "content"], {
      cwd: parent,
    });
    assert.equal(result.code, 1, project);
    assert.equal(
      result.stderr,
      `gq: --project must be lowercase letters, digits and hyphens, starting with a letter: ${project}\n`,
    );
  }
  assert.deepEqual(await readdir(parent), []);
});

test("gq new --locale sets the site's main language for the CMS deploy and the Frontend", async () => {
  const parent = await temporaryDirectory();

  const result = await runGq(
    [
      "new",
      "acme",
      "--project",
      "acme",
      "--variant",
      "content",
      "--locale",
      "pt_PT_ao90",
      "--framework",
      "astro",
    ],
    { cwd: parent },
  );

  assert.equal(result.code, 0, result.stderr);
  const root = join(parent, "acme");
  const manifest = JSON.parse(await readSite(root, "gq.ops.json"));
  assert.equal(manifest.wordpress.locale, "pt_PT_ao90");
  assert.match(result.stdout, /^Created acme \(content, pt_PT_ao90\) in /mu);
  assert.match(await readSite(root, "deploy/ploi/admin.sh"), /^WP_LOCALE="pt_PT_ao90"$/mu);
  // The Frontend's <html lang> is the page's language, which it reads from
  // gq.ops.json when it is built.
  assert.match(
    await readSite(root, "apps/frontend/src/layouts/Layout.astro"),
    /<html lang=\{language\.lang\}>/u,
  );
  assert.match(
    await readSite(root, "apps/frontend/src/lib/content.ts"),
    /^import ops from "\.\.\/\.\.\/\.\.\/\.\.\/gq\.ops\.json";$/mu,
  );
  assert.match(
    await readSite(root, "apps/frontend/src/lib/content.ts"),
    /^ {4}wordpress: manifest\.wordpress,$/mu,
  );
});

test("gq new refuses a locale that isn't a WordPress locale", async () => {
  const parent = await temporaryDirectory();

  for (const locale of ["pt-PT", "portuguese", "pt_PT;reboot"]) {
    const result = await runGq(
      ["new", "acme", "--project", "acme", "--variant", "content", "--locale", locale],
      { cwd: parent },
    );
    assert.equal(result.code, 1, locale);
    assert.equal(
      result.stderr,
      `gq: --locale must be a WordPress locale, like en_US, pt_PT or pt_PT_ao90: ${locale}\n`,
    );
  }
  assert.deepEqual(await readdir(parent), []);
});

test("outside a terminal, gq new names every value it is missing and writes nothing", async () => {
  const parent = await temporaryDirectory();

  for (const [argv, missing] of [
    [["new"], "<dir>, --project and --variant"],
    [["new", "acme", "--variant", "content"], "--project"],
    [["new", "--project", "acme"], "<dir> and --variant"],
  ]) {
    const result = await runGq(argv, { cwd: parent });
    assert.equal(result.code, 1);
    assert.equal(
      result.stderr,
      `gq: gq new is missing ${missing}; pass them, or run it in a terminal to be asked. ` +
        "Usage: gq new <dir> --project <name> --variant <content|commerce> [--locale <locale>] [--framework astro|tanstack]\n",
    );
    assert.deepEqual(result.exec.calls, []);
  }
  assert.deepEqual(await readdir(parent), []);
});

test("in a terminal, gq new asks only for the values it is missing", async () => {
  const parent = await temporaryDirectory();
  // Enter accepts the project's suggestion (the directory's name), the first
  // variant (content), the suggested framework (TanStack) and the suggested
  // language, en_US.
  const stdin = answering(["\r", "\r", "\r", "\r"]);

  const result = await runGq(["new", "acme"], { cwd: parent, stdin, interactive: true });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(stdin.prompts, 4);
  assert.match(result.stdout, /Project name/u);
  assert.match(result.stdout, /Variant/u);
  assert.match(result.stdout, /Frontend framework/u);
  assert.match(result.stdout, /Main language/u);
  assert.doesNotMatch(result.stdout, /Directory/u);
  const manifest = JSON.parse(await readSite(join(parent, "acme"), "gq.ops.json"));
  assert.equal(manifest.project, "acme");
  assert.equal(manifest.variant, "content");
  assert.equal(manifest.framework, "tanstack");
});

test("in a terminal, gq new asks a content Site for Astro or TanStack", async () => {
  const parent = await temporaryDirectory();
  // The prompt starts on TanStack; Up moves to Astro, above it.
  const stdin = answering(["\u001b[A\r"]);

  const result = await runGq(
    ["new", "acme", "--project", "acme", "--variant", "content", "--locale", "en_US"],
    { cwd: parent, stdin, interactive: true },
  );

  assert.equal(result.code, 0, result.stderr);
  assert.equal(stdin.prompts, 1);
  assert.match(result.stdout, /Frontend framework/u);
  assert.match(result.stdout, /Astro/u);
  assert.match(result.stdout, /TanStack Start/u);
  const root = join(parent, "acme");
  assert.equal(JSON.parse(await readSite(root, "gq.ops.json")).framework, "astro");
  assert.ok(await readSite(root, "apps/frontend/astro.config.mjs"));
});

test("in a terminal, gq new does not ask for a framework it was given or a commerce Site", async () => {
  for (const [argv, framework] of [
    [["--variant", "content", "--framework", "astro"], "astro"],
    [["--variant", "content", "--framework", "tanstack"], "tanstack"],
    [["--variant", "commerce"], "tanstack"],
  ]) {
    const parent = await temporaryDirectory();
    const stdin = answering([]);
    const result = await runGq(["new", "shop", "--project", "shop", "--locale", "en_US", ...argv], {
      cwd: parent,
      stdin,
      interactive: true,
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(stdin.prompts, 0, argv.join(" "));
    assert.doesNotMatch(result.stdout, /Frontend framework/u);
    assert.equal(
      JSON.parse(await readSite(join(parent, "shop"), "gq.ops.json")).framework,
      framework,
    );
  }
});

test("in a terminal, choosing commerce never asks for a framework", async () => {
  const parent = await temporaryDirectory();
  // Down moves from content to commerce.
  const stdin = answering(["\u001b[B\r"]);
  const result = await runGq(["new", "shop", "--project", "shop", "--locale", "en_US"], {
    cwd: parent,
    stdin,
    interactive: true,
  });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(stdin.prompts, 1);
  assert.doesNotMatch(result.stdout, /Frontend framework/u);
  const manifest = JSON.parse(await readSite(join(parent, "shop"), "gq.ops.json"));
  assert.equal(manifest.variant, "commerce");
  assert.equal(manifest.framework, "tanstack");
});

test("outside a terminal, gq new without --framework creates a TanStack content Site", async () => {
  const parent = await temporaryDirectory();
  const result = await runGq(["new", "acme", "--project", "acme", "--variant", "content"], {
    cwd: parent,
  });
  assert.equal(result.code, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /Frontend framework/u);
  assert.equal(
    JSON.parse(await readSite(join(parent, "acme"), "gq.ops.json")).framework,
    "tanstack",
  );
});

test("in a terminal, gq new asks for the directory and project when neither is given", async () => {
  const parent = await temporaryDirectory();
  const stdin = answering(["shop\r", "\r"]);

  const result = await runGq(
    ["new", "--variant", "content", "--framework", "astro", "--locale", "en_US"],
    {
      cwd: parent,
      stdin,
      interactive: true,
    },
  );

  assert.equal(result.code, 0, result.stderr);
  assert.equal(stdin.prompts, 2);
  // The directory defaults to the project's name.
  const manifest = JSON.parse(await readSite(join(parent, "shop"), "gq.ops.json"));
  assert.equal(manifest.project, "shop");
});

test("cancelling gq new's prompt writes nothing", async () => {
  const parent = await temporaryDirectory();
  const stdin = answering(["\u0003"]);

  const result = await runGq(["new", "--variant", "content"], {
    cwd: parent,
    stdin,
    interactive: true,
  });

  assert.equal(result.code, 1);
  assert.match(result.stdout, /gq new cancelled; nothing was written\./u);
  assert.deepEqual(await readdir(parent), []);
  assert.deepEqual(result.exec.calls, []);
});

// A terminal's input that types the next answer each time a prompt starts
// listening for keys (its first keypress listener; it adds more).
function answering(answers) {
  const stdin = new PassThrough();
  stdin.prompts = 0;
  stdin.on("newListener", (event) => {
    if (event !== "keypress" || stdin.listenerCount("keypress") > 0) return;
    const answer = answers[stdin.prompts];
    stdin.prompts += 1;
    if (answer !== undefined) setImmediate(() => stdin.write(answer));
  });
  return stdin;
}

// `NAME=value` lines, with the value as written (quotes kept).
function envEntries(text) {
  return text
    .split("\n")
    .filter((line) => /^[A-Z_][A-Z0-9_]*=/u.test(line))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]);
}
