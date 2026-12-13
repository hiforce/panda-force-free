import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RemoteRegistry } from "../../src/server/remote-terminal/registry.js";

test("remote profiles persist encrypted credentials and replay only within the authenticated owner", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-remote-"));
  let registry = new RemoteRegistry(root);
  const input = {
    id: randomUUID(),
    version: 0,
    operationId: randomUUID(),
    name: "Loopback test",
    host: "127.0.0.1",
    port: 22,
    username: "test",
    hostKey: "SHA256:" + Buffer.alloc(32).toString("base64").replace(/=+$/, ""),
    credential: { method: "password", password: "fixture-private-password" },
  };
  try {
    const concurrent = await Promise.all([registry.save("owner-one", input), registry.save("owner-one", input)]);
    expect(concurrent.map((result) => result.replayed).sort()).toEqual([false, true]);
    expect(registry.list("owner-one")).toHaveLength(1);
    expect(registry.list("owner-two")).toEqual([]);
    await expect(registry.connection("owner-two", input.id)).rejects.toThrow("notFound");
    expect(() => registry.remove("owner-two", input.id, 1)).toThrow("notFound");
    await expect(
      registry.save("owner-one", {
        ...input,
        version: 1,
        operationId: randomUUID(),
        host: "127.0.0.2",
        credential: undefined,
      }),
    ).rejects.toThrow("missingCredential");
    const renamed = await registry.save("owner-one", {
      ...input,
      version: 1,
      operationId: randomUUID(),
      name: "Renamed",
      credential: undefined,
    });
    expect(renamed.connection.version).toBe(2);
    expect(JSON.stringify(renamed)).not.toContain(input.credential.password);
    registry.close();
    expect(await readFile(join(root, "data", "remote-terminals.sqlite"), "utf8")).not.toContain(
      input.credential.password,
    );
    registry = new RemoteRegistry(root);
    expect((await registry.connection("owner-one", input.id)).secret).toEqual(input.credential);
    registry.remove("owner-one", input.id, 2);
    expect(registry.list("owner-one")).toEqual([]);
  } finally {
    registry.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("remote execution binds approval to the owner, project and connection revision and never replays", async () => {
  const { Server, utils } = await import("ssh2");
  const { sshHostFingerprint } = await import("../../src/server/remote-terminal/host-key.js");
  const host = utils.generateKeyPairSync("ed25519");
  const parsed = utils.parseKey(host.public);
  if (parsed instanceof Error) throw parsed;
  let runs = 0;
  const server = new Server({ hostKeys: [host.private] }, (client) => {
    client.on("error", () => {});
    client.on("authentication", (ctx) => {
      if (ctx.method === "password" && ctx.password === "fixture-only") ctx.accept();
      else ctx.reject(["password"]);
    });
    client.on("ready", () =>
      client.on("session", (accept) => {
        const session = accept();
        session.on("exec", (allow, _deny, request) => {
          runs++;
          const channel = allow();
          if (request.command === "hold") return;
          channel.write("fixture-only\n" + "x".repeat(34000));
          channel.exit(7);
          channel.end();
        });
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const root = await mkdtemp(join(tmpdir(), "panda-ssh-project-"));
  const registry = new RemoteRegistry(root);
  const input = {
    id: randomUUID(),
    operationId: randomUUID(),
    name: "SSH fixture",
    host: "127.0.0.1",
    port: server.address().port,
    hostKey: sshHostFingerprint(parsed.getPublicSSH()),
    username: "operator",
    version: 0,
    credential: { method: "password", password: "fixture-only" },
  };
  const call = (action: string, data: Record<string, unknown> = {}, project = "a", owner = "one") =>
    registry.projects.handle(
      owner,
      project,
      project,
      { id: input.id, version: 1, operation: randomUUID(), action, ...data },
      AbortSignal.timeout(6000),
    );
  try {
    await registry.save("one", input);
    const grant = await call("grant");
    if (!("items" in grant)) throw Error();
    const token = grant.items[0]!.grant;
    expect(token).toBeTruthy();
    const command = { grant: token, command: "fixture command", confirmed: true, operation: randomUUID() };
    await expect(call("run", command, "b")).rejects.toThrow("denied");
    await expect(call("run", command, "a", "two")).rejects.toThrow("notFound");
    await expect(call("run", { ...command, confirmed: false })).rejects.toThrow("invalidInput");
    expect(runs).toBe(0);
    const receipt = await call("run", command);
    if (!("output" in receipt)) throw Error();
    expect(receipt.output).not.toContain("fixture-only");
    expect(receipt.truncated).toBe(true);
    expect(receipt.exitCode).toBe(7);
    await expect(call("run", command)).rejects.toThrow("conflict");
    expect(runs).toBe(1);
    const history = JSON.stringify(await call("list"));
    expect(history).not.toContain("fixture command");
    expect(history).not.toContain("fixture-only");
    const holding = call("run", { ...command, operation: randomUUID(), command: "hold" }).catch((err: unknown) => err);
    for (let i = 0; i < 80 && runs !== 2; i++) await Bun.sleep(20);
    await call("revoke", { grant: token });
    expect(runs).toBe(2);
    expect(await holding).toMatchObject({ code: "commandInterrupted" });
    await expect(call("run", command)).rejects.toThrow("denied");
    const next = await call("grant");
    if (!("items" in next)) throw Error();
    expect(next.items[0]!.grant).not.toBe(token);
    await registry.save("one", { ...input, version: 1, operationId: randomUUID(), name: "updated" });
    await expect(call("run", command)).rejects.toThrow("conflict");
    const current = await call("list");
    if (!("items" in current)) throw Error();
    expect(current.items[0]!.grant).toBeUndefined();
  } finally {
    registry.close();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
