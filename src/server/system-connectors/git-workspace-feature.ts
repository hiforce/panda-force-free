import { dirname, join } from "node:path";
import { existsSync } from "node:fs";
import type { RecordStore } from "../storage-records/contracts.js";
import type { CredentialEncryption } from "../security/crypto/contracts.js";
import type { GitWorkspaceConnectorProvider } from "./ports.js";
import { GitWorkspaceBindings } from "./git-workspace-bindings.js";
import { parseGitEndpoint, GitEndpointPolicy } from "./git-settings.js";
import { openGitSshTransport } from "./git-ssh-transport.js";
import { openGitHttpTransport } from "./git-http-transport.js";
import { ConnectorError } from "./errors.js";

const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
function localPort(value: string | undefined, fallback: number) {
  if (value === undefined) return fallback;
  if (!/^\d{1,5}$/.test(value) || Number(value) > 65535) throw new Error("Invalid Git connector transport port");
  return Number(value);
}
/** Both the source entry and the bundled server use the immutable source helper shipped in the image. */
function installedSshHelper() {
  let directory = import.meta.dir;
  for (let depth = 0; depth < 12; depth++) {
    if (existsSync(join(directory, "package.json")) && existsSync(join(directory, "plugins"))) {
      const helper = join(directory, "src/server/system-connectors/git-ssh-helper.ts");
      if (existsSync(helper)) return helper;
      break;
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  throw new ConnectorError("unavailable");
}
export async function createGitWorkspaceFeature(options: {
  metadata: RecordStore;
  cipher: CredentialEncryption;
  registry: GitWorkspaceConnectorProvider;
  allows: (path: string) => boolean;
  env?: NodeJS.ProcessEnv;
  send?: typeof fetch;
  projectMatches?: (projectId: string, workspace: string, relativePath: string) => Promise<boolean>;
}) {
  const env = options.env ?? process.env;
  const policy = new GitEndpointPolicy(env, options.metadata);
  const shell = process.execPath;

  let sshPort = 0,
    httpPort = 0;
  let available = false;
  const bindings = new GitWorkspaceBindings(
    options.metadata,
    options.cipher,
    options.registry,
    options.allows,
    (record, token) => {
      if (!available) throw new ConnectorError("unavailable");
      const target = parseGitEndpoint(record.repository);
      if (target.method === "ssh")
        return [
          ["core.sshCommand", [shell, installedSshHelper(), String(sshPort), record.id, token].map(quote).join(" ")],
          ["ssh.variant", "ssh"],
        ];
      const local = "http://127.0.0.1:" + httpPort + "/panda-git/" + record.id + "/" + token;
      return [
        ["url." + local + ".insteadOf", record.repository],
        ["http." + local + ".proxy", ""],
        ["http." + local + ".followRedirects", "false"],
        ["credential." + local + ".helper", ""],
      ];
    },
    options.projectMatches,
  );
  // Only runtimes sharing the Panda container network and working directory can use this
  // loopback feature. Never pretend a separate native worker can use its localhost.
  const checkoutOnly = !!env.PANDA_FORCE_HARNESS_PROCESS_SOCKET || env.PANDA_FORCE_GIT_CHECKOUT_ONLY === "true";
  let ssh: Awaited<ReturnType<typeof openGitSshTransport>> | undefined,
    http: ReturnType<typeof openGitHttpTransport> | undefined;
  if (!checkoutOnly && !env.PANDA_FORCE_DISABLE_GIT_WORKSPACE_CONNECTORS) {
    try {
      ssh = await openGitSshTransport(bindings, policy, localPort(env.PANDA_FORCE_GIT_SSH_PORT, 17684));
      http = openGitHttpTransport(bindings, localPort(env.PANDA_FORCE_GIT_HTTP_PORT, 17683), policy, options.send);
      sshPort = ssh.port;
      httpPort = http.port;
      available = true;
      await bindings.reconcile();
    } catch {
      available = false;
      http?.close();
      await ssh?.close();
      ssh = undefined;
      http = undefined;
      // A loopback port conflict must never prevent existing PandaForce or legacy Git from starting.
      console.warn("[panda-force] Git workspace connector transport unavailable");
    }
  }
  return {
    bindings,
    // A project clone runs in the application, not in the native agent's network namespace.
    get projectCheckoutOnly() {
      return checkoutOnly && !env.PANDA_FORCE_DISABLE_GIT_WORKSPACE_CONNECTORS;
    },
    get available() {
      return available;
    },
    async close() {
      available = false;
      http?.close();
      await ssh?.close();
    },
  };
}
