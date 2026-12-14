import { openGitSigningLease } from "./git-signing.js";
import { spawn } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { ConnectorSettings } from "../../shared/connectors/contracts.js";
import type { SystemConnectorAdapter } from "./ports.js";
import { ConnectorError } from "./errors.js";
import { GitEndpointPolicy, projectGitLogin, gitCredentials, gitSettings, parseGitEndpoint } from "./git-settings.js";

const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
type GitInvocation = { directory: string; repository: string; env: NodeJS.ProcessEnv };
const asks = [
  "#!/bin/sh",
  'case "$1" in',
  '  *Username*) cat "$PANDA_GIT_USERNAME_FILE" ;;',
  '  *Password*) cat "$PANDA_GIT_TOKEN_FILE" ;;',
  "  *) exit 1 ;;",
  "esac",
  "",
].join("\n");

/** Credentials exist only inside a unique private operation directory; no inherited Git/SSH config is consulted. */
export async function withGitCredential<T>(
  policy: GitEndpointPolicy,
  settings: ConnectorSettings,
  credentials: ConnectorSettings,
  work: (invocation: GitInvocation) => Promise<T>,
) {
  const endpoint = parseGitEndpoint(settings.repository);
  const relay = await policy.destination(endpoint);
  const directory = await mkdtemp(join(tmpdir(), "panda-git-connector-"));
  let lease: Awaited<ReturnType<typeof openGitSigningLease>> | undefined;
  try {
    await chmod(directory, 0o700);
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: directory,
      XDG_CONFIG_HOME: directory,
      LC_ALL: "C",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      GIT_ALLOW_PROTOCOL: endpoint.method,
      GIT_SSH_VARIANT: "ssh",
    };
    let repository = endpoint.repository;
    if (endpoint.method === "ssh") {
      const key = join(directory, "identity"),
        knownHosts = join(directory, "known_hosts");
      if (credentials.agentSocket) {
        if (credentials.signingConnector)
          lease = await openGitSigningLease(credentials.agentSocket, credentials.signingConnector);
        env.SSH_AUTH_SOCK = lease?.socket ?? credentials.agentSocket;
      }
      await writeFile(key, credentials.agentSocket ? credentials.agentPublicKey + "\n" : credentials.privateKey, {
        mode: 0o600,
        flag: "wx",
      });
      await writeFile(knownHosts, "panda-repository " + settings.hostKey + "\n", { mode: 0o600, flag: "wx" });
      const command = [
        "ssh",
        "-F",
        "/dev/null",
        "-oBatchMode=yes",
        "-oIdentitiesOnly=yes",
        "-oStrictHostKeyChecking=yes",
        "-oHostKeyAlias=panda-repository",
        "-oGlobalKnownHostsFile=/dev/null",
        "-oUserKnownHostsFile=" + knownHosts,
        "-oPasswordAuthentication=no",
        "-oKbdInteractiveAuthentication=no",
        "-oConnectTimeout=8",
        "-oClearAllForwardings=yes",
        "-i",
        key,
      ];

      if (relay) {
        command.push("-oHostName=" + relay.host, "-p", String(relay.port));
        // Keep scp-style relative remote paths unchanged; strip the explicit port from an SSH URL
        // to prevent Git's own -p option from overriding the operator-approved relay.
        if (repository.startsWith("ssh://"))
          repository = "ssh://" + endpoint.username + "@" + endpoint.host + "/" + endpoint.path;
      }
      env.GIT_SSH_COMMAND = command.map(quote).join(" ");
    } else {
      if (relay) {
        const ip = relay.host.includes(":") ? "[" + relay.host + "]" : relay.host;
        env.GIT_CONFIG_COUNT = "1";
        env.GIT_CONFIG_KEY_0 = "http.curloptResolve";
        env.GIT_CONFIG_VALUE_0 = endpoint.host + ":" + endpoint.port + ":" + ip;
      }
      const askpass = join(directory, "askpass"),
        username = join(directory, "username"),
        token = join(directory, "token");
      await writeFile(askpass, asks, { mode: 0o700, flag: "wx" });
      await writeFile(username, settings.username, { mode: 0o600, flag: "wx" });
      await writeFile(token, credentials.token, { mode: 0o600, flag: "wx" });
      env.GIT_ASKPASS = askpass;
      env.PANDA_GIT_USERNAME_FILE = username;
      env.PANDA_GIT_TOKEN_FILE = token;
    }
    return await work({ directory, repository, env });
  } finally {
    lease?.close();
    await rm(directory, { recursive: true, force: true });
  }
}

async function readRemote(invocation: GitInvocation, signal: AbortSignal) {
  signal.throwIfAborted();
  const result = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(
      "git",
      [
        "-c",
        "credential.helper=",
        "-c",
        "http.followRedirects=false",
        "-c",
        "protocol.file.allow=never",
        "-c",
        "protocol.ext.allow=never",
        "ls-remote",
        "--quiet",
        "--",
        invocation.repository,
      ],
      {
        cwd: invocation.directory,
        env: invocation.env,
        stdio: ["ignore", "ignore", "ignore"],
        detached: true,
      },
    );
    const stop = () => {
      if (child.pid)
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
    };
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    child.once("error", (error) => {
      signal.removeEventListener("abort", stop);
      reject(error);
    });
    child.once("close", (code) => {
      signal.removeEventListener("abort", stop);
      resolve(code);
    });
  });
  if (result !== 0 || signal.aborted) throw new ConnectorError("verificationFailed");
}
export function gitConnectorAdapter(
  env: NodeJS.ProcessEnv = process.env,
  invoke: (invocation: GitInvocation, signal: AbortSignal) => Promise<void> = readRemote,
  policy = new GitEndpointPolicy(env),
): SystemConnectorAdapter {
  return {
    capabilities: ["git-workspace", "project-git-checkout"],
    supportedActions: ["observe-ssh-host-key", "bind-git-workspace", "checkout-project-code"],
    normalizeSettings: (settings) => gitSettings(policy, settings),
    verifiesAtUse: (settings, capability) => capability === "project-git-checkout" && !!projectGitLogin(settings),
    normalizeCredentials: gitCredentials,
    credentialScope: (settings) =>
      JSON.stringify([
        settings.repository,
        settings.method,
        settings.username,
        settings.fingerprint,
        settings.repositoryScope,
      ]),
    async test(settings, credentials, signal) {
      await withGitCredential(policy, gitSettings(policy, settings), credentials, (invocation) =>
        invoke(invocation, signal),
      );
    },
  };
}
