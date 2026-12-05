// What gq site check's security area reaches beyond the CMS's .env, for the
// readiness worlds: the Ploi one-off script that lists the database user's
// grants (answered at once, already stripped as the script's sed leaves
// them), and the Cloudflare zone's DNS records and rate-limiting entrypoint,
// read with the edge check token.
import assert from "node:assert/strict";

import { loginRule } from "../../src/cloudflare/cms-edge.mjs";
import { GRANTS_MARKER } from "../../src/site/security.mjs";

export const EDGE_CHECK_TOKEN = "edge-check-token-value";

// What Ploi's database user gets on its own database, narrowed to what
// WordPress needs.
export function narrowGrants(database) {
  return [
    "GRANT USAGE ON *.*",
    `GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, ALTER, INDEX ON \`${database}\`.*`,
  ];
}

/**
 * The parts of a readiness world's state the security area reads, for a CMS
 * on `host` whose database is `database`: all as they should be.
 */
export function securityState({ host, database }) {
  return {
    grants: narrowGrants(database),
    grantsExit: 0,
    scripts: [],
    dnsRecords: [
      {
        id: "record-1",
        type: "A",
        name: host,
        content: "203.0.113.10",
        proxied: true,
      },
    ],
    rateLimit: { id: "ruleset-1", rules: [{ id: "rule-1", ...loginRule("free") }] },
  };
}

/**
 * The answer to a security request, or undefined when `request` isn't one.
 * `server` and `zone` are the fixture's Ploi server and Cloudflare zone IDs.
 */
export function securityResponse(state, { method, url, headers, body }, { server, zone }) {
  const { hostname, pathname } = new URL(url);
  if (hostname === "ploi.io" && pathname === `/api/servers/${server}/scripts/run`) {
    assert.equal(method, "POST");
    const script = JSON.parse(body);
    state.scripts.push(script);
    return { data: { id: 7 } };
  }
  if (hostname === "ploi.io" && pathname === `/api/servers/${server}/scripts/run/7`) {
    return {
      data: {
        status: "finished",
        exit_code: state.grantsExit,
        output: `${GRANTS_MARKER}=begin\n${state.grants.join("\n")}\n${GRANTS_MARKER}=end\n`,
      },
    };
  }
  if (hostname !== "api.cloudflare.com") return undefined;
  assert.equal(headers.Authorization, `Bearer ${EDGE_CHECK_TOKEN}`);
  if (method === "GET" && pathname === `/client/v4/zones/${zone}/dns_records`) {
    const name = new URL(url).searchParams.get("name");
    return {
      success: true,
      result: state.dnsRecords.filter((record) => record.name === name),
    };
  }
  if (
    method === "GET" &&
    pathname === `/client/v4/zones/${zone}/rulesets/phases/http_ratelimit/entrypoint`
  ) {
    return state.rateLimit
      ? { success: true, result: state.rateLimit }
      : new Response(JSON.stringify({ success: false, errors: [] }), { status: 404 });
  }
  return undefined;
}
