// Stand-ins for what gq site check's integrity, grants and vulnerability
// checks reach (src/site/integrity.mjs, src/site/security.mjs,
// src/site/advisories.mjs): Ploi's one-off script API, answering the
// integrity script with a report and the database user's grants, and
// Composer, answering `composer audit`. A healthy CMS unless a test says otherwise.
import { integrityMarker } from "../../src/site/integrity.mjs";
import { GRANTS_MARKER } from "../../src/site/security.mjs";

// The report the integrity script prints for a CMS that is what its
// composer.lock says, with nothing added.
export function cleanIntegrity() {
  return {
    core: { exit: 0, lines: [] },
    plugins: { exit: 0, lines: [] },
    lock: true,
    installed: true,
    locked: [
      ["wp-plugin/wp-graphql", "plugins", "wp-graphql", "2.29.0"],
      ["getquick/getquick-theme", "themes", "getquick-theme", "0.6.2"],
      ["getquick/gq-config", "mu-plugins", "gq-config", "0.4.3"],
    ],
    versions: {
      "wp-plugin/wp-graphql": "2.29.0",
      "getquick/getquick-theme": "0.6.2",
      "getquick/gq-config": "0.4.3",
    },
    entries: {
      plugins: ["wp-graphql/"],
      themes: ["getquick-theme/"],
      "mu-plugins": ["gq-config/", "bedrock-autoloader.php"],
    },
    uploads: { count: 0, files: [] },
  };
}

// The Site checkout's own files the checks read: its CMS's composer.lock
// (composer audit's input) and the must-use loader every skeleton has.
export const CHECKOUT_FILES = Object.freeze({
  "apps/cms/composer.lock": "{}\n",
  "apps/cms/web/app/mu-plugins/bedrock-autoloader.php": "<?php\n",
});

/**
 * Answers Ploi's one-off scripts on `serverId` for `project`, or returns
 * undefined for any other request. `state.integrity` is the report (null: the
 * script prints none); `state.scripts` records each script sent.
 */
export function ploiScripts(state, { project, serverId = "12" }) {
  return ({ method, pathname, body }) => {
    if (method === "POST" && pathname === `/api/servers/${serverId}/scripts/run`) {
      state.scripts.push(JSON.parse(body));
      return { data: { id: 77 } };
    }
    if (method === "GET" && pathname === `/api/servers/${serverId}/scripts/run/77`) {
      const output =
        (state.integrity === null
          ? "php: command not found\n"
          : `${integrityMarker(project)}=${JSON.stringify(state.integrity)}\n`) +
        grantsOutput(state);
      return { data: { status: "finished", exit_code: 0, output } };
    }
    return undefined;
  };
}

// The grants part's answer: `state.grants` (stripped lines, as the server's
// sed leaves them) between its markers, or its failure when `grantsExit` isn't
// 0; nothing when the world has no grants.
function grantsOutput(state) {
  if (!state.grants) return "";
  if (state.grantsExit) return `${GRANTS_MARKER}=failed\n`;
  return `${GRANTS_MARKER}=begin\n${state.grants.join("\n")}\n${GRANTS_MARKER}=end\n`;
}

/** `composer audit --format=json`'s answer for `state.advisories`. */
export function composerAudit(state) {
  return ({ command, args }) => {
    if (command !== "composer" || args[0] !== "audit") return undefined;
    const found = Object.keys(state.advisories).length > 0;
    return {
      code: found ? 1 : 0,
      stdout: JSON.stringify({ advisories: found ? state.advisories : [], abandoned: [] }),
    };
  };
}
