import { envFailure, isEnvPath, ploiErrorDetail } from "./errors.mjs";

import { isParseableDotenv } from "../dotenv-text.mjs";

const apiOrigin = "https://ploi.io";

// The .env text of a `GET /sites/{site}/env` answer, or null when it holds
// none. Ploi documents { content }; the live API has answered { data }, so
// both are read, content first.
// The message for a Ploi site's .env gq read but may not edit, and so never
// changes.
export const UNREADABLE_ENV =
  "gq couldn't read the Ploi site's .env as one it may edit (only NAME=value lines, `#` comments and blank lines), so it didn't change it: fix the .env by hand in Ploi, then re-run.";

// What a `GET /sites/{site}/env` answer (asked with allowNotFound) says:
// "missing" only for Ploi's 404; "present" only for text that parses as a
// .env; "unreadable" for anything else (empty, junk such as "Permission
// denied", a shape gq doesn't know), which nothing may ever be written over.
export function ploiEnvAnswer(response) {
  if (response === null) return { status: "missing", text: null };
  const text = ploiEnvText(response);
  return isParseableDotenv(text)
    ? { status: "present", text }
    : { status: "unreadable", text: null };
}

export function ploiEnvText(response) {
  for (const value of [response?.content, response?.data, response?.env]) {
    if (typeof value === "string") return value;
  }
  return null;
}

// Minimal Ploi API client scoped to one server, for provisioning and
// releases. Request bodies may carry secrets
// (database passwords, .env contents), so they never go through argv and
// errors never echo them back.
export function createPloiServerClient({ token, serverId, fetch }) {
  if (!token) throw new Error("PLOI_API_TOKEN is missing; run this through gq sigillo run.");
  if (!serverId) throw new Error("gq.ops.json ploi.serverId is required.");

  async function request(method, path, body, { allowNotFound = false } = {}) {
    const response = await fetch(`${apiOrigin}/api/servers/${serverId}${path}`, {
      method,
      signal: AbortSignal.timeout(60_000),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    if (allowNotFound && response.status === 404) return null;
    let data;
    try {
      // A body that is JSON null is never taken for the 404 null below.
      data = text ? (JSON.parse(text) ?? {}) : {};
    } catch {
      data = {};
    }
    if (!response.ok) {
      if (isEnvPath(path)) {
        throw Object.assign(new Error(envFailure(method, response.status)), {
          status: response.status,
        });
      }
      const detail = ploiErrorDetail(data);
      throw Object.assign(
        new Error(
          `Ploi ${method} ${path} failed with ${response.status}${detail && `: ${detail}`}`,
        ),
        { status: response.status },
      );
    }
    return data;
  }

  async function list(path) {
    const items = [];
    let next = `${path}${path.includes("?") ? "&" : "?"}per_page=100`;
    for (let page = 0; next && page < 50; page += 1) {
      const response = await request("GET", next);
      items.push(...(response.data ?? []));
      const url = response.links?.next ?? response.meta?.next_page_url;
      next = url
        ? new URL(url).pathname.replace(`/api/servers/${serverId}`, "") + new URL(url).search
        : null;
    }
    // A listing cut short would look complete.
    if (next) throw new Error(`Ploi GET ${path} has more than 50 pages.`);
    return items;
  }

  return { request, list };
}
