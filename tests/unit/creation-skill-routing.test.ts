import { expect, test } from "bun:test";
import { CreationError } from "../../src/server/creation/contracts.js";
import { creationRoutes } from "../../src/server/creation/integration/routes.js";
import { RequestBodyError } from "../../src/server/http/body.js";
import { skillWorkspaceRoutes } from "../../src/server/skill-workspace/routes.js";
import { SkillRegistryError } from "../../src/server/skills/errors.js";
import { skillManagementRoutes } from "../../src/server/skills/integration/management-routes.js";
import { skillCatalogRoutes } from "../../src/server/skills/integration/routes.js";
import { templateDraftRoutes } from "../../src/server/templates/integration/draft-routes.js";
import { serveRoutes } from "../support/routing-fixture.js";

async function expectError(response: Response, status: number, messageId: string, code?: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = await response.json();
  expect(body.messageId).toBe(messageId);
  expect(body.code).toBe(code);
}

test("creation keeps origin and owner before body parsing and reports a runtime selection conflict", async () => {
  let owners = 0;
  let submissions = 0;
  let authorized = false;
  const service = {
    submit() {
      submissions++;
      throw new CreationError("runtimeSelectionUnavailable");
    },
  };
  const routes = creationRoutes(service as unknown as Parameters<typeof creationRoutes>[0], () => {
    owners++;
    if (!authorized) throw new CreationError("notFound");
    return "owner";
  });
  await serveRoutes(routes, async (base) => {
    const path = "/api/document-creations";
    const submit = (body: string, origin = base) => fetch(base + path, { method: "POST", body, headers: { origin } });
    await expectError(await submit("[", "https://foreign.example"), 403, "creation.identityRequired");
    expect(owners).toBe(0);
    await expectError(await submit("["), 403, "creation.identityRequired");
    expect(owners).toBe(1);
    authorized = true;
    await expectError(await submit("["), 400, "creation.invalidInput");
    expect(submissions).toBe(0);
    await expectError(await submit("{}"), 409, "harness.selectionError", "runtimeSelectionUnavailable");
    expect(submissions).toBe(1);
  });
});

test("creation command availability and exact queries are checked before bounded bodies", async () => {
  const receipts: unknown[] = [];
  const service = {
    list(actor: string, project: string) {
      expect([actor, project]).toEqual(["owner", "space"]);
      return [];
    },
    readNotification(actor: string, input: unknown) {
      receipts.push(input);
      return { actor };
    },
  };
  const routes = creationRoutes(service as unknown as Parameters<typeof creationRoutes>[0], () => "owner");
  await serveRoutes(routes, async (base) => {
    const path = base + "/api/document-creations";
    const command = (suffix: string, body: string) =>
      fetch(path + suffix, { method: "POST", body, headers: { origin: base } });
    const oversized = "{}".padEnd(4097);
    await expectError(
      await command("/notifications/read?invalid=1", oversized),
      400,
      "creation.invalidInput",
      "invalidInput",
    );
    await expectError(await command("/notifications/read", oversized), 413, "creation.invalidInput");
    await expectError(await command("/history/clear", oversized), 503, "creation.unavailable", "unavailable");
    await expectError(await command("/goal", "["), 503, "creation.unavailable", "unavailable");
    expect(await (await command("/notifications/read", '{"receipt":"example"}')).json()).toEqual({ actor: "owner" });
    expect(receipts).toEqual([{ receipt: "example" }]);
    const history = await fetch(path + "?project=space");
    expect(history.status).toBe(200);
    expect((await history.json()).tasks).toEqual([]);
    const method = await fetch(path + "/notifications/read");
    expect(method.status).toBe(405);
    expect(method.headers.get("allow")).toBe("POST");
  });
});

test("skill catalog and management retain different error mappings", async () => {
  let catalogError: Error = new SkillRegistryError("notFound");
  let ownerRequired = true;
  const catalog = {
    list() {
      throw catalogError;
    },
    detail() {
      throw new SkillRegistryError("notFound");
    },
  };
  const owner = () => {
    if (ownerRequired) throw new SkillRegistryError("notFound");
    return "owner";
  };
  const catalogPort = catalog as unknown as Parameters<typeof skillCatalogRoutes>[0];
  await serveRoutes(
    [...skillCatalogRoutes(catalogPort, owner), ...skillManagementRoutes(catalogPort, owner)],
    async (base) => {
      await expectError(await fetch(base + "/api/skills?view=unknown"), 403, "skills.identityRequired");
      ownerRequired = false;
      await expectError(await fetch(base + "/api/skills?view=unknown"), 400, "skills.invalidInput", "invalidInput");
      await expectError(await fetch(base + "/api/skills"), 503, "skills.unavailable");
      catalogError = new RequestBodyError("Unexpected internal error", 413);
      await expectError(await fetch(base + "/api/skills"), 503, "skills.unavailable");
      await expectError(await fetch(base + "/api/skill-packs/detail"), 404, "skills.notFound", "notFound");
      await expectError(
        await fetch(base + "/api/skill-packs/exports", { method: "PUT", body: "[" }),
        400,
        "skills.invalidInput",
      );
    },
  );
});

test("skill workspace resolves the owner before origin and validates the query before the command body", async () => {
  let owners = 0;
  let changes = 0;
  const service = {
    change() {
      changes++;
      return { changed: true };
    },
  };
  const routes = skillWorkspaceRoutes(service as unknown as Parameters<typeof skillWorkspaceRoutes>[0], () => {
    owners++;
    return "owner";
  });
  await serveRoutes(routes, async (base) => {
    const path = "/api/skill-workspace/commands";
    const change = (suffix: string, body: string, origin = base) =>
      fetch(base + path + suffix, { method: "POST", body, headers: { origin } });
    await expectError(await change("?extra=1", "[", "https://foreign.example"), 403, "plugins.identityRequired");
    expect(owners).toBe(1);
    const oversized = "{}".padEnd(128 * 1024 + 1);
    await expectError(await change("?extra=1", oversized), 400, "skillWorkspace.invalidInput", "invalidInput");
    await expectError(await change("", oversized), 413, "skillWorkspace.invalidInput");
    expect(changes).toBe(0);
    expect(await (await change("", "{}")).json()).toEqual({ changed: true });
    expect(changes).toBe(1);
  });
});

test("skill and template writes keep separate envelopes and validate identity and query before reading bodies", async () => {
  const writes: unknown[][] = [];
  const skill = {
    setExports(input: unknown, actor: string) {
      writes.push(["exports", actor, input]);
      return { id: "example", version: "1.0.0" };
    },
    detail() {
      return { id: "example", version: "1.0.0" };
    },
  };
  const templates = {
    list(actor: string) {
      expect(actor).toBe("owner");
      return [];
    },
    execute(actor: string, action: string, input: unknown) {
      writes.push([action, actor, input]);
      return { action };
    },
  };
  let authorized = false;
  const owner = () => {
    if (!authorized) throw new Error("Missing identity");
    return "owner";
  };
  await serveRoutes(
    [
      ...skillManagementRoutes(skill as unknown as Parameters<typeof skillManagementRoutes>[0], owner),
      ...templateDraftRoutes(templates as unknown as Parameters<typeof templateDraftRoutes>[0], owner),
    ],
    async (base) => {
      const write = (path: string, method: string, body: string, origin = base) =>
        fetch(base + path, { method, body, headers: { origin } });
      const exports = "/api/skill-packs/exports",
        drafts = "/api/template-drafts";
      await expectError(await write(exports, "PUT", "["), 403, "skills.identityRequired");
      await expectError(await write(drafts, "POST", "["), 403, "plugins.identityRequired");
      authorized = true;
      await expectError(await write(exports, "PUT", "[", "https://foreign.example"), 403, "skills.identityRequired");
      await expectError(await write(exports, "PUT", "{}".padEnd(16385)), 413, "skills.invalidInput");
      await expectError(await write(drafts + "?invalid=1", "POST", "["), 400, "plugins.invalidPackage", "invalidInput");
      await expectError(await write(drafts, "POST", "["), 400, "plugins.invalidPackage");
      await expectError(await write(drafts + "/review", "POST", "{}".padEnd(4097)), 413, "plugins.invalidPackage");
      expect(writes).toEqual([]);
      expect((await write(exports, "PUT", '{"selected":["example"]}')).status).toBe(200);
      expect((await write(drafts + "/fork", "POST", '{"id":"example"}')).status).toBe(201);
      expect(await (await fetch(base + drafts)).json()).toEqual([]);
      expect(writes).toEqual([
        ["exports", "owner", { selected: ["example"] }],
        ["fork", "owner", { id: "example" }],
      ]);
    },
  );
});
