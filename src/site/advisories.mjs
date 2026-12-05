// `gq site check`'s vulnerability check of the CMS's Composer dependencies
// (gq-platform ADR 0017), in its Security area:
//
//   composer-audit  `composer audit --locked --no-dev` on the Site's
//                   apps/cms/composer.lock: no installed package has a known
//                   security advisory. Composer asks the advisory databases
//                   of the CMS's repositories (Packagist's, which covers PHP
//                   libraries such as Composer's own dependencies, phpdotenv
//                   or Guzzle); repo.wp-packages.org publishes none, so
//                   WordPress plugins and themes are not covered by it.
//                   An advisory the Site has judged not to apply goes in
//                   apps/cms/composer.json's audit ignore list, which
//                   Composer honours (`config.audit.ignore`; Composer 2.10
//                   also reads `config.policy.advisories`).
//
// It runs the host's Composer in the Site's checkout, with the command's
// COMPOSER_AUTH (gq sigillo run reads it from GQ Platform ops; the CI
// Worker has it from gq ci deploy), and changes nothing.

import { access } from "node:fs/promises";
import { join } from "node:path";

import { CMS_PATH } from "../cms/local.mjs";
import { notReady, ok } from "./readiness.mjs";

const AREA = "security";
const LISTED = 10;

/**
 * The advisories in `composer audit --format=json`'s output, as
 * [{ package, title, cve, severity, link }], or null when it isn't that.
 */
export function parseComposerAudit(stdout) {
  const text = String(stdout ?? "");
  const start = text.indexOf("{");
  if (start === -1) return null;
  let report;
  try {
    report = JSON.parse(text.slice(start));
  } catch {
    return null;
  }
  if (!report || typeof report !== "object" || !("advisories" in report)) return null;
  // PHP encodes an empty map as [].
  const byPackage = Array.isArray(report.advisories) ? {} : (report.advisories ?? {});
  return Object.entries(byPackage).flatMap(([name, advisories]) =>
    Object.values(advisories ?? {}).map((advisory) => ({
      package: advisory.packageName ?? name,
      title: advisory.title ?? "",
      cve: advisory.cve ?? null,
      severity: advisory.severity ?? null,
      link: advisory.link ?? null,
    })),
  );
}

/** The check `advisories` (parseComposerAudit's) make. */
export function auditCheck(advisories) {
  const name = "composer-audit";
  if (advisories.length === 0) {
    return {
      area: AREA,
      ...ok(name, "composer audit finds no security advisory for apps/cms/composer.lock"),
    };
  }
  const packages = [...new Set(advisories.map((advisory) => advisory.package))];
  const shown = advisories
    .slice(0, LISTED)
    .map(
      (advisory) =>
        `${advisory.package}: ${advisory.cve ?? advisory.title}${advisory.severity ? ` (${advisory.severity})` : ""}`,
    );
  const more =
    advisories.length > shown.length ? `; and ${advisories.length - shown.length} more` : "";
  return {
    area: AREA,
    ...notReady(
      name,
      `composer audit finds ${advisories.length} security advis${advisories.length === 1 ? "ory" : "ories"} in ${packages.length} package${packages.length === 1 ? "" : "s"}: ${shown.join("; ")}${more}`,
      `update them (pnpm cms:composer:update ${packages.join(" ")}), commit apps/cms/composer.json and composer.lock, and release the CMS (pnpm push fix); an advisory that doesn't apply goes in apps/cms/composer.json's audit ignore list (config.audit.ignore), with why`,
    ),
  };
}

/** The Site's CMS composer.lock against Composer's advisory databases. */
export async function composerAuditReadiness({ projectRoot, env, exec }) {
  const name = "composer-audit";
  const cmsRoot = join(projectRoot, CMS_PATH);
  try {
    await access(join(cmsRoot, "composer.lock"));
  } catch {
    return [
      {
        area: AREA,
        ...notReady(
          name,
          `${CMS_PATH}/composer.lock is missing from this checkout`,
          "run this from the Site's checkout",
        ),
      },
    ];
  }
  let result;
  try {
    result = await exec(
      "composer",
      ["audit", "--locked", "--no-dev", "--format=json", "--no-interaction"],
      { cwd: cmsRoot, env: { ...env, COMPOSER_NO_INTERACTION: "1" } },
    );
  } catch {
    return [
      {
        area: AREA,
        ...notReady(
          name,
          "Composer isn't installed here, so composer.lock wasn't audited",
          "install Composer (the CI image has it), then check again",
        ),
      },
    ];
  }
  const advisories = parseComposerAudit(result.stdout);
  if (advisories === null) {
    // Composer's stderr names hosts and packages, never COMPOSER_AUTH.
    const why =
      (result.stderr ?? "")
        .trim()
        .split("\n")
        .find((line) => line.trim()) ?? "";
    return [
      {
        area: AREA,
        ...notReady(
          name,
          `composer audit didn't report (exit ${result.code})${why ? `: ${why.trim().slice(0, 200)}` : ""}`,
          "check COMPOSER_AUTH reaches it (run this through gq sigillo run staging), then check again",
        ),
      },
    ];
  }
  return [auditCheck(advisories)];
}
