import { expect, test } from "bun:test";
import { request } from "node:http";
import { ConnectionError } from "../../src/server/connections/errors.js";
import { DocumentError } from "../../src/server/documents/errors.js";
import { RequestBodyError } from "../../src/server/http/body.js";
import { knowledgeGenerationRoutes } from "../../src/server/knowledge/integration/generation-routes.js";
import { knowledgeRecordRoutes } from "../../src/server/knowledge/integration/record-routes.js";
import { knowledgeRoutes } from "../../src/server/knowledge/integration/routes.js";
import { searchRoutes, type SearchApi } from "../../src/server/search/integration/routes.js";
import { SourceError } from "../../src/shared/packages/sources/contracts.js";
import { isRecord } from "../../src/shared/records.js";
import { serveRoutes } from "../support/routing-fixture.js";

function write(base: string, path: string, body: string, method = "POST", origin = base) {
  return fetch(base + path, { method, body, headers: { origin } });
}

async function problem(response: Response, status: number, body: object) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual(body);
}

function paddedObject(bytes: number) {
  return "{}".padEnd(bytes);
}

test("search enforces origin and byte limits before calling its API and keeps coded errors", async () => {
  const calls: string[] = [];
  let failure: Error | undefined;
  const api = {
    query() {
      calls.push("query");
      if (failure) throw failure;
      return {};
    },
    review() {
      calls.push("review");
      return {};
    },
  } as unknown as SearchApi;

  await serveRoutes(searchRoutes(api), async (base) => {
    const query = "/api/search/query";
    const review = "/api/search/analyzers/review";
    const method = await write(base, query, "[", "PUT", "https://foreign.example");
    expect(method.status).toBe(405);
    expect(method.headers.get("allow")).toBe("POST");
    await problem(await write(base, query, "[", "POST", "https://foreign.example"), 403, {
      code: "forbidden",
      messageKey: "search.forbidden",
    });
    for (const [path, maximum] of [
      [query, 128 * 1024],
      [review, 4 * 1024 * 1024],
    ] as const) {
      await problem(await write(base, path, paddedObject(maximum + 1)), 413, {
        code: "invalidInput",
        messageKey: "search.invalidInput",
      });
      expect((await write(base, path, paddedObject(maximum))).status).toBe(200);
    }
    expect(calls).toEqual(["query", "review"]);
    for (const [error, status, code] of [
      [new ConnectionError("notFound", 404), 404, "unavailable"],
      [new DocumentError("notFound", 404), 404, "notFound"],
      [new SourceError("invalidSource"), 400, "invalidInput"],
      [new Error("unclassified"), 503, "unavailable"],
    ] as const) {
      failure = error;
      await problem(await write(base, query, "{}"), status, { code, messageKey: "search." + code });
    }
  });
}, 10000);

test("search cancels a disconnected request and runs an independent request only once", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const finished = Promise.withResolvers<void>();
  let calls = 0;
  const api = {
    async query(_context, input, _test, signal) {
      calls++;
      if (isRecord(input) && input.wait === true) {
        started.resolve(signal);
        if (!signal.aborted)
          await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
        finished.resolve();
      }
      return { complete: true };
    },
  } satisfies Pick<SearchApi, "query">;

  await serveRoutes(searchRoutes(api as SearchApi), async (base) => {
    const path = "/api/search/query";
    const client = request(base + path, { method: "POST", headers: { origin: base, "content-length": 13 } });
    client.on("error", started.reject);
    try {
      client.end('{"wait":true}');
      const signal = await started.promise;
      expect(signal.aborted).toBe(false);
      const response = await write(base, path, "{}");
      expect(await response.json()).toEqual({ complete: true });
      expect(signal.aborted).toBe(false);
      client.destroy();
      await finished.promise;
      expect(signal.aborted).toBe(true);
      expect(calls).toBe(2);
    } finally {
      client.destroy();
    }
  });
}, 10000);

test("knowledge preserves owner, URL validation and body limits in each route family", async () => {
  const reports: unknown[] = [];
  let owners = 0;
  let denied = true;
  const options = {
    owner() {
      owners++;
      if (denied) throw new DocumentError("notFound", 404);
      return "owner";
    },
    report(error: unknown) {
      reports.push(error);
    },
    available: () => true,
  };
  const routes = [
    ...knowledgeRoutes({} as Parameters<typeof knowledgeRoutes>[0], {
      ...options,
      review: {} as NonNullable<Parameters<typeof knowledgeRoutes>[1]["review"]>,
    }),
    ...knowledgeGenerationRoutes({} as Parameters<typeof knowledgeGenerationRoutes>[0], options),
    ...knowledgeRecordRoutes(
      {
        async detail() {
          throw new RequestBodyError("Unexpected internal error", 413);
        },
      },
      options,
    ),
  ];

  await serveRoutes(routes, async (base) => {
    const path = "/api/knowledge/tasks";
    const foreign = "https://foreign.example";
    await problem(await write(base, path, "[", "POST", foreign), 403, { code: "forbidden" });
    expect(owners).toBe(0);
    await problem(await write(base, path, "["), 404, { code: "notFound" });
    expect(owners).toBe(1);
    const record = "/api/knowledge/records/detail";
    await problem(await fetch(base + record + "?project=p&project=q"), 400, { code: "invalidInput" });
    expect(owners).toBe(1);
    await problem(await fetch(base + record + "?project=p&id=r"), 404, { code: "notFound" });
    expect(owners).toBe(2);
    denied = false;
    await problem(await write(base, path + "?extra=1", "["), 503, { code: "unavailable" });
    await problem(await write(base, "/api/knowledge/generation-sources?extra=1", paddedObject(4097)), 400, {
      code: "invalidInput",
    });
    for (const [route, maximum, verb] of [
      ["/api/knowledge/review-policy", 4096, "PUT"],
      [path, 16 * 1024, "POST"],
      ["/api/knowledge/generation-preview", 256 * 1024, "POST"],
      [path + "/approve", 1024 * 1024, "POST"],
    ] as const) {
      await problem(await write(base, route, paddedObject(maximum + 1), verb), 413, { code: "invalidInput" });
    }
    expect(reports).toEqual([]);
    await problem(await fetch(base + record + "?project=p&id=r"), 503, { code: "unavailable" });
    expect(reports).toHaveLength(1);
    expect(reports[0]).toBeInstanceOf(RequestBodyError);
  });
}, 10000);
