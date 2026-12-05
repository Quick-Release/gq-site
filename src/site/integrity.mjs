// `gq site check`'s integrity and malware checks of the production CMS
// (gq-platform ADR 0017), in its Security area. One read-only Ploi one-off
// script, as the CMS's system user, reports what the server has:
//
//   wp-core-checksums    `wp core verify-checksums`: WordPress core's files
//                        match WordPress.org's checksums for its version. The
//                        deploy deletes readme.html, license.txt and
//                        wp-config-sample.php, so those are left out.
//   wp-plugin-checksums  `wp plugin verify-checksums --all`: each WordPress.org
//                        plugin's files match WordPress.org's. Plugins with no
//                        WordPress.org checksums (GETQUICK's, Human Made's) are
//                        skipped by WP-CLI; plugins the Site patches
//                        (apps/cms/patches/<plugin>) are left out.
//   wp-plugins-themes    the plugins, themes and must-use plugins on disk are
//                        the deployed composer.lock's, at its versions
//                        (Composer's vendor/composer/installed.json), or files
//                        the Site's own checkout has: nothing else is there.
//   uploads-php          no PHP file in web/app/uploads (an empty "Silence is
//                        golden" index.php some plugins write is allowed).
//
// Only paths, package names and versions come back, never a file's content
// or the .env. The script writes nothing on the server.

import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { CMS_PATH } from "../cms/local.mjs";
import { runServerScript, shellQuote, sitePath } from "../db/sync.mjs";
import { createPloiServerClient } from "../ploi/server-client.mjs";
import { messageOf, notReady, ok } from "./readiness.mjs";

const AREA = "security";

// Ploi's limit on a one-off script.
const SCRIPT_LIMIT = 7500;

// Core files the CMS deploy deletes after every Composer install.
export const DELETED_CORE_FILES = Object.freeze([
  "readme.html",
  "license.txt",
  "wp-config-sample.php",
]);

// The CMS's content directories under web/app, by Composer package type.
export const PACKAGE_DIRECTORIES = Object.freeze({
  "wordpress-plugin": "plugins",
  "wordpress-theme": "themes",
  "wordpress-muplugin": "mu-plugins",
});

// How many paths a report keeps (the alert has 2,000 characters for all).
const LISTED = 10;

const THROUGH_SIGILLO = "run this through gq sigillo run staging (pnpm site:check)";

const RECOVER =
  "compare the files on the server, then release the CMS (pnpm push fix), which installs from composer.lock again, and rotate the CMS's keys and salts if code was changed";
const COMPROMISE = `treat it as a compromise until shown otherwise: ${RECOVER}`;

export function integrityMarker(project) {
  return `${String(project)
    .toUpperCase()
    .replace(/[^A-Z0-9]/gu, "_")}_INTEGRITY`;
}

/**
 * The server script: WP-CLI's checksums, then PHP reports what is on disk as
 * one JSON line after `marker=`. `patched` are the plugins the Site patches;
 * `append` is more read-only script to run in the CMS's directory afterwards
 * (security.mjs's database grants), so the server is asked once.
 */
export function integrityScript({ path, marker, patched = [], append = "" }) {
  const pluginExclude = patched.length > 0 ? ` --exclude=${shellQuote(patched.join(","))}` : "";
  return `set -uo pipefail
umask 077
cd ${shellQuote(`${path}/${CMS_PATH}`)} || { echo "${marker}=nocms"; exit 1; }
GQ_CORE_OUTPUT="$(wp core verify-checksums --exclude=${DELETED_CORE_FILES.join(",")} 2>&1)"
GQ_CORE_EXIT=$?
GQ_PLUGIN_OUTPUT="$(wp plugin verify-checksums --all --format=csv${pluginExclude} 2>&1)"
GQ_PLUGIN_EXIT=$?
export GQ_CORE_OUTPUT GQ_CORE_EXIT GQ_PLUGIN_OUTPUT GQ_PLUGIN_EXIT
php <<'PHP'
<?php
$json = function ($path) {
    $text = @file_get_contents($path);
    return $text === false ? null : json_decode($text, true);
};
$types = ${phpArray(PACKAGE_DIRECTORIES)};
$lock = $json('composer.lock');
$installed = $json('vendor/composer/installed.json');
$installed = $installed['packages'] ?? $installed;
$locked = [];
foreach (is_array($lock) ? ($lock['packages'] ?? []) : [] as $p) {
    if (!isset($types[$p['type'] ?? ''])) continue;
    $dir = $p['extra']['installer-name'] ?? substr(strrchr($p['name'], '/'), 1);
    $locked[] = [$p['name'], $types[$p['type']], $dir, $p['version'] ?? ''];
}
$versions = [];
foreach (is_array($installed) ? $installed : [] as $p) {
    if (isset($p['name'], $types[$p['type'] ?? ''])) $versions[$p['name']] = $p['version'] ?? '';
}
$entries = [];
foreach ($types as $kind) {
    $entries[$kind] = [];
    foreach (@scandir("web/app/$kind") ?: [] as $entry) {
        if ($entry[0] === '.') continue;
        $entries[$kind][] = is_dir("web/app/$kind/$entry") ? "$entry/" : $entry;
    }
}
$php = [];
$count = 0;
if (is_dir('web/app/uploads')) {
    $files = new RecursiveIteratorIterator(new RecursiveDirectoryIterator('web/app/uploads', FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::LEAVES_ONLY, RecursiveIteratorIterator::CATCH_GET_CHILD);
    foreach ($files as $file) {
        if (!$file->isFile() || !preg_match('/\\.(php\\d*|phtml|pht|phps|phar)$/i', $file->getFilename())) continue;
        if (strtolower($file->getFilename()) === 'index.php' && $file->getSize() < 100
            && preg_match('/^<\\?php\\s*(\\/\\/\\s*silence is golden\\.?)?\\s*(\\?>)?\\s*$/i', (string) @file_get_contents($file->getPathname()))) continue;
        $count++;
        if (count($php) < ${LISTED}) $php[] = substr($file->getPathname(), strlen('web/app/uploads/'));
    }
}
$lines = function ($name, $keep) {
    $out = [];
    foreach (preg_split('/\\r?\\n/', (string) getenv($name)) as $line) {
        $line = trim($line);
        if ($line !== '' && preg_match($keep, $line) && count($out) < ${LISTED}) $out[] = substr($line, 0, 200);
    }
    return $out;
};
echo '${marker}=' . json_encode([
    'core' => ['exit' => (int) getenv('GQ_CORE_EXIT'), 'lines' => $lines('GQ_CORE_OUTPUT', '/^(Warning|Error):/')],
    'plugins' => ['exit' => (int) getenv('GQ_PLUGIN_EXIT'), 'lines' => $lines('GQ_PLUGIN_OUTPUT', '/(^Error:|,"?(Checksum does not match|File was added|File is missing)"?$)/')],
    'lock' => is_array($lock),
    'installed' => is_array($installed),
    'locked' => $locked,
    'versions' => $versions,
    'entries' => $entries,
    'uploads' => ['count' => $count, 'files' => $php],
], JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE) . "\\n";
PHP
${append}`;
}

function phpArray(map) {
  return `[${Object.entries(map)
    .map(([key, value]) => `'${key}' => '${value}'`)
    .join(", ")}]`;
}

/** The report after `marker=` in a script's output, or null. */
export function parseIntegrityReport(output, marker) {
  const line = new RegExp(`^${marker}=(.*)$`, "mu").exec(output ?? "")?.[1];
  if (!line) return null;
  try {
    const report = JSON.parse(line);
    return report && typeof report === "object" ? report : null;
  } catch {
    return null;
  }
}

/**
 * The checks a report makes. `checkout` is the Site's own entries under
 * apps/cms/web/app, by directory ("name/" for a directory), which the server
 * may also have (a Site's own plugin or must-use file, or one gq sync wrote).
 */
export function integrityChecks(report, checkout = {}) {
  return [
    coreCheck(report.core),
    pluginChecksumCheck(report.plugins),
    packagesCheck(report, checkout),
    uploadsCheck(report.uploads),
  ].map((check) => ({ area: AREA, ...check }));
}

function coreCheck(core) {
  const name = "wp-core-checksums";
  if (core?.exit === 0) {
    return ok(name, "WordPress core's files match WordPress.org's checksums for its version");
  }
  const lines = core?.lines ?? [];
  return notReady(
    name,
    lines.length > 0
      ? `wp core verify-checksums failed: ${lines.join("; ")}`
      : `wp core verify-checksums failed (exit ${core?.exit ?? "unknown"})`,
    COMPROMISE,
  );
}

function pluginChecksumCheck(plugins) {
  const name = "wp-plugin-checksums";
  if (plugins?.exit === 0) {
    return ok(
      name,
      "every WordPress.org plugin's files match WordPress.org's checksums (others have none to compare)",
    );
  }
  const lines = plugins?.lines ?? [];
  return notReady(
    name,
    lines.length > 0
      ? `wp plugin verify-checksums failed: ${lines.join("; ")}`
      : `wp plugin verify-checksums failed (exit ${plugins?.exit ?? "unknown"})`,
    COMPROMISE,
  );
}

function packagesCheck(report, checkout) {
  const name = "wp-plugins-themes";
  if (!report.lock || !report.installed) {
    return notReady(
      name,
      `the server's CMS has no readable ${report.lock ? "vendor/composer/installed.json" : "composer.lock"}`,
      "release the CMS (pnpm push fix)",
    );
  }
  const locked = report.locked ?? [];
  const problems = [];
  for (const [kind, entries] of Object.entries(report.entries ?? {})) {
    const expected = new Set(locked.filter(([, k]) => k === kind).map(([, , dir]) => `${dir}/`));
    const own = new Set(checkout[kind] ?? []);
    const extra = entries.filter((entry) => !expected.has(entry) && !own.has(entry));
    if (extra.length > 0) {
      problems.push(
        `web/app/${kind} has ${listed(extra.map((entry) => entry.replace(/\/$/u, "")))}, which neither composer.lock nor the Site's repository has`,
      );
    }
    const present = new Set(entries);
    const missing = locked.filter(([, k, dir]) => k === kind && !present.has(`${dir}/`));
    if (missing.length > 0) {
      problems.push(
        `composer.lock has ${listed(missing.map(([pkg]) => pkg))}, missing from web/app/${kind}`,
      );
    }
  }
  const drift = locked.filter(
    ([pkg, , , version]) =>
      (report.versions ?? {})[pkg] !== undefined && report.versions[pkg] !== version,
  );
  const unrecorded = locked.filter(([pkg]) => (report.versions ?? {})[pkg] === undefined);
  if (drift.length > 0 || unrecorded.length > 0) {
    problems.push(
      `Composer's install differs from composer.lock: ${listed([
        ...drift.map(([pkg, , , version]) => `${pkg} ${report.versions[pkg]} (locked ${version})`),
        ...unrecorded.map(([pkg]) => `${pkg} not installed by Composer`),
      ])}`,
    );
  }
  if (problems.length === 0) {
    return ok(
      name,
      `the CMS's ${locked.length} plugins, themes and must-use plugins are composer.lock's, at its versions, and nothing else is installed`,
    );
  }
  return notReady(
    name,
    problems.join("; "),
    `treat an unexpected plugin or theme as a compromise until shown otherwise: keep a copy for analysis, remove it from the server, ${RECOVER}`,
  );
}

function uploadsCheck(uploads) {
  const name = "uploads-php";
  const count = uploads?.count ?? 0;
  if (count === 0) return ok(name, "web/app/uploads holds no PHP file");
  const files = uploads.files ?? [];
  return notReady(
    name,
    `web/app/uploads holds ${count} PHP file${count === 1 ? "" : "s"}: ${files.join(", ")}${count > files.length ? ", …" : ""}`,
    "uploads never hold PHP: treat it as a compromise, keep a copy for analysis, delete it from the server, and find how it got there",
  );
}

function listed(items) {
  const shown = items.slice(0, LISTED);
  return `${shown.join(", ")}${items.length > shown.length ? `, and ${items.length - shown.length} more` : ""}`;
}

// The Site's own entries under apps/cms/web/app, and the plugins it patches
// (apps/cms/patches/<plugin>), from its checkout.
export async function checkoutEntries(projectRoot) {
  const cms = join(projectRoot, CMS_PATH);
  const entries = {};
  for (const kind of Object.values(PACKAGE_DIRECTORIES)) {
    entries[kind] = (await listDirectory(join(cms, "web", "app", kind)))
      .filter((entry) => !entry.name.startsWith("."))
      .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name));
  }
  const patched = (await listDirectory(join(cms, "patches")))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  return { entries, patched };
}

async function listDirectory(path) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

/** The production CMS's integrity, by one read-only Ploi script. */
export async function integrityReadiness(options) {
  return (await runIntegrity(options)).checks;
}

/**
 * Runs the integrity script, with `append` after it, and resolves to its
 * checks and the script's whole output (null when it didn't run in the CMS's
 * directory), which `append`'s reader parses.
 */
export async function runIntegrity({ ops, env, fetch, projectRoot, append = "", pollMs }) {
  const name = "cms-integrity";
  const add = (check) => ({ checks: [{ area: AREA, ...check }], output: null });
  if (!env.PLOI_API_TOKEN || !ops.ploi?.serverId || !ops.ploi?.siteId || !ops.domains?.admin) {
    return add(
      notReady(
        name,
        "the CMS's files can't be checked without PLOI_API_TOKEN, gq.ops.json ploi.serverId/siteId and domains.admin",
        `${THROUGH_SIGILLO} once pnpm ploi:provision has run`,
      ),
    );
  }
  const { entries, patched } = await checkoutEntries(projectRoot);
  const marker = integrityMarker(ops.project);
  let execution;
  try {
    const client = createPloiServerClient({
      token: env.PLOI_API_TOKEN,
      serverId: ops.ploi.serverId,
      fetch,
    });
    const site = (await client.request("GET", `/sites/${ops.ploi.siteId}`))?.data ?? {};
    const user = ops.ploi.systemUser ?? site.system_user;
    if (!user)
      throw new Error(
        "neither gq.ops.json ploi.systemUser nor the Ploi site names its system user",
      );
    const script = integrityScript({
      path: sitePath({
        systemUser: user,
        domain: site.domain ?? ops.domains.admin,
        projectRoot: ops.ploi.projectRoot ?? site.project_root ?? "/",
      }),
      marker,
      patched,
      append,
    });
    if (script.length > SCRIPT_LIMIT) {
      throw new Error(`the integrity script is longer than Ploi's ${SCRIPT_LIMIT} characters`);
    }
    execution = await runServerScript(client, script, {
      user,
      what: "the integrity script",
      ...(pollMs === undefined ? {} : { pollMs }),
    });
  } catch (error) {
    return add(
      notReady(
        name,
        `couldn't run the integrity script on the CMS's server: ${messageOf(error)}`,
        "retry",
      ),
    );
  }
  if (new RegExp(`^${marker}=nocms$`, "mu").test(execution.output ?? "")) {
    return add(
      notReady(
        name,
        `the server has no ${CMS_PATH} at the Ploi site's path`,
        "check gq.ops.json ploi and domains.admin",
      ),
    );
  }
  const report = parseIntegrityReport(execution.output, marker);
  if (!report) {
    return {
      ...add(
        notReady(
          name,
          `the integrity script reported nothing (exit ${execution.exit_code ?? "unknown"}): is PHP on the server's PATH?`,
          "retry; if it persists, run it by hand on the server",
        ),
      ),
      output: execution.output ?? "",
    };
  }
  return { checks: integrityChecks(report, entries), output: execution.output ?? "" };
}
