import { resolve } from "node:path";
import { CLIENT_SHARED_RUNTIMES } from "../src/shared/client-entrypoints.js";

const root = resolve(import.meta.dir, "..");

const commands = [
  {
    name: "frontend",
    args: [
      "bun",
      "build",
      "src/client/composition/app.js",
      "--target=browser",
      "--outfile=public/app.bundle.js",
      "--watch",
      "--no-clear-screen",
    ],
  },
  {
    // Login-page scripts referenced directly by index.html before authentication.
    name: "frontend-login",
    args: [
      "bun",
      "build",
      "src/client/auth/auth-bootstrap.ts",
      "src/client/startup/panda-brand.js",
      "--target=browser",
      "--outdir=public",
      "--entry-naming=[name].[ext]",
      "--external=/app.bundle.js",
      "--watch",
      "--no-clear-screen",
    ],
  },
  ...Object.entries(CLIENT_SHARED_RUNTIMES).map(([source, output]) => ({
    name: "frontend-" + output,
    args: [
      "bun",
      "build",
      "src/client/" + source,
      "--target=browser",
      "--outfile=public/" + output,
      "--watch",
      "--no-clear-screen",
    ],
  })),
  {
    name: "server",
    args: ["bun", "--watch", "--no-clear-screen", "src/server/main.ts"],
  },
];

const children = commands.map((command) => ({
  ...command,
  process: Bun.spawn(command.args, {
    cwd: root,
    env: process.env,
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  }),
}));

let stopping = false;

async function stop(code: number) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.process.exitCode == null) child.process.kill("SIGTERM");
  }
  await Promise.allSettled(children.map((child) => child.process.exited));
  process.exit(code);
}

process.on("SIGINT", () => {
  void stop(0);
});
process.on("SIGTERM", () => {
  void stop(0);
});

const exited = await Promise.race(
  children.map(async (child) => ({
    name: child.name,
    code: await child.process.exited,
  })),
);

if (!stopping) {
  console.error(`[panda-force] ${exited.name} development process exited with code ${exited.code}`);
  await stop(exited.code || 1);
}
