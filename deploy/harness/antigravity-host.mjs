// One private systemd Accept=yes connection per scoped task. Never accept a command or arbitrary forwarding target.
import process from "node:process";
import { setTimeout, clearTimeout } from "node:timers";
import { spawn } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { createServer, connect } from "node:net";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { dirname, basename, join } from "node:path";
const [binary, ...roots] = process.argv.slice(2);
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const timer = setTimeout(() => process.exit(1), 15000);
let proxyPath,
  child,
  proxy,
  opened = false;
function check(value) {
  if (!value) throw Error("Invalid scoped ACP request");
}
try {
  for await (const line of lines) {
    let msg = line;
    if (!opened) {
      check(line.length < 1048576);
      const frame = JSON.parse(line);
      if (!child) {
        if (frame.method === "panda/image") {
          clearTimeout(timer);
          const { runImage } = await import("./image.mjs");
          const controller = new globalThis.AbortController();
          process.stdin.once("end", () => controller.abort());
          const result = await runImage(binary, process.env, frame.params, controller.signal);
          process.stdout.end(JSON.stringify(result) + "\n", () => process.exit(0));
          break;
        }
        check(frame.method === "initialize");
        const { cwd, agent } = frame.params.pandaHost;
        delete frame.params.pandaHost;
        check(
          typeof cwd === "string" &&
            roots.includes(dirname(cwd)) &&
            realpathSync(cwd) === cwd &&
            /^\.panda-harness-catalog-[a-f0-9-]{36}$/.test(basename(cwd)),
        );
        check(typeof agent === "string" && /^panda-application-[a-f0-9-]{36}$/.test(agent));
        const file = join(cwd, ".agents", "agents", agent + ".md"),
          socket = join(cwd, ".panda-mcp.sock");
        check(realpathSync(file) === file && lstatSync(file).isFile() && lstatSync(socket).isSocket());
        proxyPath = socket;
        proxy = createServer((peer) => {
          const upstream = connect(socket);
          upstream.on("error", () => peer.destroy());
          peer.on("error", () => upstream.destroy());
          peer.on("close", () => upstream.destroy());
          upstream.on("close", () => peer.destroy());
          peer.pipe(upstream).pipe(peer);
        });
        proxy.listen(0, "127.0.0.1");
        await once(proxy, "listening");
        child = spawn(binary, ["acp", "--sandbox", "--process-per-session", "--disable-telemetry", "--agent", agent], {
          cwd,
          stdio: ["pipe", "inherit", "ignore"],
        });
        child.on("exit", (code) => process.exit(code ?? 1));
        clearTimeout(timer);
      } else if (frame.method === "session/new") {
        check(frame.params.cwd === dirname(proxyPath));
        for (const server of frame.params.mcpServers) {
          check(server.type === "http" && server.name === "panda" && server.url === "http://127.0.0.1:0/mcp");
          server.url = "http://127.0.0.1:" + proxy.address().port + "/mcp";
        }
        opened = true;
      }
      msg = JSON.stringify(frame);
    }
    if (!child.stdin.write(msg + "\n")) await once(child.stdin, "drain");
  }
} finally {
  clearTimeout(timer);
  child?.kill();
  proxy?.close();
}
