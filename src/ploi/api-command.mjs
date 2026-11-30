import { readFile } from "node:fs/promises";
import { printValue } from "../cli/output.mjs";
import { readDotenv } from "../dotenv-text.mjs";
import { ploiEnvText } from "./server-client.mjs";
import { redactSecrets } from "../cli/redact.mjs";
import { createPloiClient } from "./api-client.mjs";
import { ploiCatalog } from "./api-endpoints.mjs";
import { confirmMutation, withSpinner } from "../cli/ui.mjs";

export const PLOI_API_OPTIONS = [
  "server",
  "site",
  "path",
  "query",
  "data",
  "dataFile",
  "page",
  "perPage",
  "maxPages",
  "all",
  "yes",
  "dryRun",
];

export function isPloiApiCommand(command) {
  return command[0] === "ploi" && command[1] === "api";
}

export function validatePloiApiCommand(parsed) {
  const action = parsed.command[2];
  if (!action) {
    throw new Error(
      "Usage: gq ploi api <operation-id>, gq ploi api list, or gq ploi api describe <operation-id>.",
    );
  }
  if (action === "list") {
    if (parsed.command.length !== 3) {
      throw new Error("gq ploi api list does not accept positional arguments.");
    }
    rejectOptionsExcept(parsed, ["group", "search"]);
    return;
  }
  if (action === "describe") {
    if (parsed.command.length !== 4) {
      throw new Error("gq ploi api describe requires an operation ID.");
    }
    rejectOptionsExcept(parsed, []);
    return;
  }
  if (parsed.command.length !== 3) {
    throw new Error(`Unknown Ploi API command: ${parsed.command.join(" ")}.`);
  }
  rejectOptionsExcept(parsed, PLOI_API_OPTIONS);
}

export function runPloiApiCatalogCommand(parsed, io) {
  const action = parsed.command[2];
  if (action === "list") {
    const endpoints = ploiCatalog.list({
      group: parsed.group,
      search: parsed.search,
    });
    printValue(
      io,
      endpoints.map(({ id, method, path, summary }) => ({
        id,
        method,
        path,
        summary,
      })),
      parsed,
    );
    return true;
  }
  if (action === "describe") {
    const endpoint = ploiCatalog.get(parsed.command[3]);
    printValue(
      io,
      {
        ...endpoint,
        pathParameters: pathParameterNames(endpoint.path).join(", "),
        mutationRequiresConfirmation: endpoint.method !== "GET",
      },
      parsed,
    );
    return true;
  }
  return false;
}

export async function runPloiApiCommand({ context, parsed, fetch, io, interactive }) {
  const endpoint = ploiCatalog.get(parsed.command[2]);
  const environment = isEnvironmentOperation(endpoint);
  // A Site's .env never reaches the terminal: no query or pagination that
  // could carry or follow it.
  if (
    environment &&
    (parsed.all || parsed.query?.length || parsed.page || parsed.perPage || parsed.maxPages)
  ) {
    throw new Error("environment.* operations take no --all or --query (nor paging options).");
  }
  const pathParameters = parseNameValues(parsed.path, "--path");
  const query = parseNameValues(parsed.query, "--query", { repeated: true });
  applyContextPathDefaults(endpoint, pathParameters, parsed, context);
  if (parsed.page) query.page = positiveInteger(parsed.page, "--page");
  if (parsed.perPage) query.per_page = positiveInteger(parsed.perPage, "--per-page");

  const body = await readBody(parsed, context);
  const client = createPloiClient({
    token: context.env.PLOI_API_TOKEN,
    fetchImplementation: fetch,
  });
  const request = client.prepareEndpoint(endpoint, {
    pathParameters,
    query,
    body,
  });

  if (parsed.dryRun) {
    printValue(
      io,
      environment
        ? { operation: endpoint.id, method: request.method, path: new URL(request.url).pathname }
        : redactSecrets({
            operation: endpoint.id,
            method: request.method,
            url: request.url,
            body: request.body,
          }),
      { json: true },
    );
    return;
  }

  if (endpoint.method !== "GET" && !parsed.yes) {
    if (!interactive) {
      throw new Error(
        `${endpoint.id} changes remote state. Re-run with --yes or inspect it with --dry-run.`,
      );
    }
    const confirmed = await confirmMutation(
      redactSecrets({
        operation: endpoint.id,
        method: request.method,
        url: environment ? new URL(request.url).pathname : request.url,
      }),
    );
    if (!confirmed) return;
  }

  const result = await withSpinner(
    `Running ${endpoint.id}`,
    () =>
      client.executeEndpoint(endpoint, {
        pathParameters,
        query,
        body,
        paginate: parsed.all,
        maxPages: parsed.maxPages ? positiveInteger(parsed.maxPages, "--max-pages") : undefined,
      }),
    interactive,
  );
  // A Site's .env, read or written, never reaches the terminal: a read prints
  // only how many assignments it has, a write only that it succeeded.
  if (environment) {
    printValue(io, environmentSummary(endpoint, result), { json: true });
    return;
  }
  printValue(io, redactSecrets(result), { json: true });
}

function isEnvironmentOperation(endpoint) {
  return endpoint.id.startsWith("environment.");
}

function environmentSummary(endpoint, result) {
  if (endpoint.method !== "GET") return { operation: endpoint.id, status: "updated" };
  const text = ploiEnvText(result);
  const count = text === null ? null : readDotenv(text).assignments.length;
  return {
    operation: endpoint.id,
    summary:
      count === null
        ? "The .env couldn't be read; view it in the Ploi dashboard."
        : `The .env has ${count} assignment${count === 1 ? "" : "s"}; view it in the Ploi dashboard.`,
  };
}

async function readBody(parsed, context) {
  if (parsed.data !== undefined && parsed.dataFile !== undefined) {
    throw new Error("Use either --data or --data-file, not both.");
  }
  if (parsed.data !== undefined) return parseJson(parsed.data, "--data");
  if (parsed.dataFile !== undefined) {
    const path = context.resolvePath(parsed.dataFile);
    return parseJson(await readFile(path, "utf8"), path);
  }
  return undefined;
}

function applyContextPathDefaults(endpoint, values, parsed, context) {
  const placeholders = new Set(pathParameterNames(endpoint.path));
  if (placeholders.has("server") && values.server === undefined) {
    values.server = parsed.server || context.env.PLOI_SERVER_ID || context.config.ploi?.serverId;
  }
  if (placeholders.has("site") && values.site === undefined) {
    values.site = parsed.site || context.env.PLOI_SITE_ID || context.config.ploi?.siteId;
  }
}

function pathParameterNames(path) {
  return [...new Set([...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]))];
}

function parseNameValues(entries, option, { repeated = false } = {}) {
  const result = {};
  for (const entry of entries || []) {
    const separator = entry.indexOf("=");
    if (separator <= 0) {
      throw new Error(`${option} must use name=value syntax.`);
    }
    const name = entry.slice(0, separator);
    const value = entry.slice(separator + 1);
    if (!repeated && Object.hasOwn(result, name)) {
      throw new Error(`${option} ${name} was provided more than once.`);
    }
    if (repeated && Object.hasOwn(result, name)) {
      result[name] = Array.isArray(result[name]) ? [...result[name], value] : [result[name], value];
    } else {
      result[name] = value;
    }
  }
  return result;
}

// JSON.parse's own message quotes the input, which may be a .env or a
// token, so the error names only where the JSON came from.
function parseJson(value, source) {
  let parsed;
  let valid = true;
  try {
    parsed = JSON.parse(value);
  } catch {
    valid = false;
  }
  if (!valid) throw new Error(`${source} isn't valid JSON.`);
  return parsed;
}

function positiveInteger(value, option) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${option} must be a positive integer.`);
  }
  return parsed;
}

function rejectOptionsExcept(parsed, allowed) {
  const globals = new Set(["command", "help", "json", "project", "config"]);
  const accepted = new Set(allowed);
  for (const key of Object.keys(parsed)) {
    if (!globals.has(key) && !accepted.has(key)) {
      throw new Error(
        `--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)} is not valid for ${parsed.command.join(" ")}.`,
      );
    }
  }
}
