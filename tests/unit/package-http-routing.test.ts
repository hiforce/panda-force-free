import { expect, test } from "bun:test";
import { DocumentError } from "../../src/server/documents/errors.js";
import { packageSourceRoutes } from "../../src/server/package-sources/routes.js";
import { pluginRoutes } from "../../src/server/plugins/integration/routes.js";
import { siteSampleRoutes } from "../../src/server/plugins/integration/site-sample-routes.js";
import { PluginRegistryError } from "../../src/server/plugins/errors.js";
import { sourceTemplateImportRoutes } from "../../src/server/templates/integration/source-import-routes.js";
import { SourceError } from "../../src/shared/packages/sources/contracts.js";
import { NativeSlidesTemplateError } from "../../src/shared/slides/templates.js";
import { serveRoutes } from "../support/routing-fixture.js";

async function expectProblem(response: Response, status: number, messageId: string, code?: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = await response.json();
  expect(body.messageId).toBe(messageId);
  expect(body.code).toBe(code);
}

test("package routes preserve each write origin, identity and body error envelope", async () => {
  let owners = 0;
  let authorized = false;
  const owner = () => {
    owners++;
    if (!authorized) throw new Error("Identity could not be resolved");
    return "owner";
  };
  const routes = [
    ...packageSourceRoutes(
      {} as Parameters<typeof packageSourceRoutes>[0],
      owner,
      {} as Parameters<typeof packageSourceRoutes>[2],
    ),
    ...sourceTemplateImportRoutes({} as Parameters<typeof sourceTemplateImportRoutes>[0], owner),
    ...pluginRoutes({} as Parameters<typeof pluginRoutes>[0], owner),
  ];

  await serveRoutes(routes, async (base) => {
    const send = (path: string, method: string, body: string, origin = base) =>
      fetch(base + path, { method, body, headers: { origin } });
    const wrongMethod = await send("/api/package-sources", "DELETE", "[", "https://foreign.example");
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get("allow")).toBe("GET, POST");
    const cases = [
      {
        path: "/api/package-sources/cancel",
        method: "POST",
        maximum: 4096,
        identity: "sources.identityRequired",
        oversize: "sources.stageInvalidInput",
      },
      {
        path: "/api/templates/from-source/review",
        method: "POST",
        maximum: 128 * 1024,
        identity: "plugins.identityRequired",
        oversize: "plugins.invalidPackage",
      },
      {
        path: "/api/document-packages/state",
        method: "PUT",
        maximum: 4096,
        identity: "plugins.identityRequired",
        oversize: "plugins.packageTooLarge",
        plugin: true,
      },
    ];
    for (const { path, method, identity, plugin } of cases) {
      await expectProblem(
        await send(path, method, "[", "https://foreign.example"),
        403,
        plugin ? "plugins.crossOrigin" : identity,
        plugin ? "crossOrigin" : undefined,
      );
    }
    expect(owners).toBe(0);
    for (const { path, method, identity, plugin } of cases)
      await expectProblem(await send(path, method, "["), 403, identity, plugin ? "identityRequired" : undefined);
    expect(owners).toBe(cases.length);
    authorized = true;
    for (const { path, method, maximum, oversize } of cases)
      await expectProblem(await send(path, method, "{}".padEnd(maximum + 1)), 413, oversize);
    await expectProblem(
      await send("/api/package-sources?unknown=1", "POST", "["),
      400,
      "sources.stageInvalidInput",
      "stageInvalidInput",
    );
  });
});

test("template and plugin classifiers preserve source, presentation and document errors", async () => {
  let failure: Error;
  const review = () => {
    throw failure;
  };
  const owner = () => "owner";
  const routes = [
    ...sourceTemplateImportRoutes({ review } as unknown as Parameters<typeof sourceTemplateImportRoutes>[0], owner),
    ...pluginRoutes({ review } as unknown as Parameters<typeof pluginRoutes>[0], owner),
  ];
  await serveRoutes(routes, async (base) => {
    const template = "/api/templates/from-source/review";
    const plugin = "/api/document-packages/review";
    for (const [path, error, status, messageId, code] of [
      [template, new SourceError("sourceRateLimited"), 429, "sources.sourceRateLimited", "sourceRateLimited"],
      [
        template,
        new NativeSlidesTemplateError("invalidMapping"),
        400,
        "templates.officeInvalidMapping",
        "invalidMapping",
      ],
      [template, new DocumentError("notFound", 404), 404, "documents.notFound", undefined],
      [plugin, new DocumentError("notFound", 404), 404, "documents.notFound", "notFound"],
    ] as const) {
      failure = error;
      await expectProblem(
        await fetch(base + path, { method: "POST", headers: { origin: base }, body: "{}" }),
        status,
        messageId,
        code,
      );
    }
  });
});

test("site sample downloads verify access again after reading ZIP bytes", async () => {
  const calls: string[] = [];
  let revokeOnRead = false;
  let authorized = true;
  const service = {
    requireArtifact() {
      calls.push("authorize");
      if (!authorized) throw new PluginRegistryError("sampleArtifactUnavailable");
      return {};
    },
  };
  const zip = Uint8Array.of(0x50, 0x4b, 0x05, 0x06);
  const routes = siteSampleRoutes(
    service as unknown as Parameters<typeof siteSampleRoutes>[0],
    {
      async download() {
        calls.push("download");
        if (revokeOnRead) authorized = false;
        return Buffer.from(zip);
      },
    } as Parameters<typeof siteSampleRoutes>[1],
    () => "owner",
  );
  await serveRoutes(routes, async (base) => {
    const path = base + "/api/site-samples/download?id=00000000-0000-4000-8000-000000000001";
    const allowed = await fetch(path);
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("content-type")).toBe("application/zip");
    expect(allowed.headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(await allowed.arrayBuffer())).toEqual(zip);
    expect(calls).toEqual(["authorize", "download", "authorize"]);
    calls.length = 0;
    revokeOnRead = true;
    const rejected = await fetch(path);
    expect(rejected.headers.get("content-disposition")).toBeNull();
    await expectProblem(rejected, 404, "plugins.sampleArtifactUnavailable", "sampleArtifactUnavailable");
    expect(calls).toEqual(["authorize", "download", "authorize"]);
  });
});
