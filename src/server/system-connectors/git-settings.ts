import { GitAccessStore } from "./git-access.js";
import type { RecordStore } from "../storage-records/contracts.js";
import { createHash } from "node:crypto";
import { utils } from "ssh2";
import type { ConnectorSettings } from "../../shared/connectors/contracts.js";
import { normalizedSshKey } from "../connections/adapters/ssh-key-policy.js";
import { ConnectorError } from "./errors.js";

export interface GitEndpoint {
  method: "ssh" | "https";
  host: string;
  port: number;
  username?: string;
  path: string;
  repository: string;
}
const hostName = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;
const userName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;
const pathPart = /^[a-zA-Z0-9_.-]{1,255}$/;
const defaults = [
  "e.coding.net:22",
  "e.coding.net:443",
  "github.com:22",
  "github.com:443",
  "gitlab.com:22",
  "gitlab.com:443",
  "cnb.cool:22",
  "cnb.cool:443",
];

function endpointHost(value: string) {
  return hostName.test(value) && !value.includes("..");
}
export interface GitRelay {
  host: string;
  port: number;
}
export class GitEndpointPolicy {
  private readonly permitted: Set<string>;
  private readonly relays: ReadonlyMap<string, GitRelay>;
  readonly access?: GitAccessStore;
  private readonly dynamic: boolean;
  constructor(env: NodeJS.ProcessEnv = process.env, store?: RecordStore) {
    const approved: unknown = JSON.parse(env.PANDA_FORCE_GIT_CONNECTOR_ENDPOINTS || JSON.stringify(defaults));
    if (
      !Array.isArray(approved) ||
      approved.length > 128 ||
      !approved.every((item) => {
        if (typeof item !== "string") return false;
        const match = /^([a-z0-9.-]+):(\d{1,5})$/.exec(item);
        return !!match && endpointHost(match[1]) && +match[2] >= 1 && +match[2] <= 65535;
      })
    )
      throw new Error("Invalid approved Git endpoints");
    this.permitted = new Set(approved);
    this.dynamic = !!store && !env.PANDA_FORCE_GIT_CONNECTOR_ENDPOINTS;
    if (store) this.access = new GitAccessStore(store, approved, !this.dynamic, undefined, env);
    const raw: unknown = JSON.parse(env.PANDA_FORCE_GIT_CONNECTOR_SSH_RELAYS || "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).length > 32)
      throw new Error("Invalid approved Git relays");
    const entries = Object.entries(raw).map(([key, value]) => {
      if (
        !this.permitted.has(key) ||
        !value ||
        typeof value !== "object" ||
        Object.keys(value).length !== 2 ||
        typeof value.host !== "string" ||
        !endpointHost(value.host) ||
        !Number.isSafeInteger(value.port) ||
        value.port < 1 ||
        value.port > 65535
      )
        throw new Error("Invalid approved Git relay");
      return [key, { host: value.host, port: value.port }] as const;
    });
    this.relays = new Map(entries);
  }
  allows(target: GitEndpoint) {
    if (!this.dynamic && !this.permitted.has(target.host + ":" + target.port))
      throw new ConnectorError("gitEndpoint", 403);
  }
  async destination(target: GitEndpoint) {
    const relay = this.relay(target);
    if (!this.dynamic || !this.access) return relay;
    if (relay) {
      const rule = await this.access.read();
      if (
        !rule.trusted.includes(target.host + ":" + target.port) &&
        (rule.mode === "strict" || (rule.ports.length && !rule.ports.includes(target.port)))
      )
        throw new ConnectorError("gitEndpoint", 403);
      return relay;
    }
    return { host: await this.access.address(target), port: target.port };
  }
  relay(target: GitEndpoint) {
    this.allows(target);
    return target.method === "ssh" ? this.relays.get(target.host + ":" + target.port) : undefined;
  }
}

export function parseGitEndpoint(value: unknown): GitEndpoint {
  if (typeof value !== "string" || value.length > 2048 || /[^\x21-\x7e]/.test(value))
    throw new ConnectorError("invalidInput");
  let target: GitEndpoint;
  if (value.startsWith("ssh://") || value.startsWith("https://")) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new ConnectorError("invalidInput");
    }
    const method = url.protocol === "ssh:" ? "ssh" : "https";
    if (
      url.password ||
      url.hash ||
      url.search ||
      !endpointHost(url.hostname) ||
      (method === "ssh" ? !userName.test(url.username) : !!url.username)
    )
      throw new ConnectorError("invalidInput");
    target = {
      method,
      host: url.hostname,
      port: url.port ? Number(url.port) : method === "ssh" ? 22 : 443,
      ...(method === "ssh" ? { username: url.username } : {}),
      path: url.pathname.replace(/^\//, ""),
      repository: value,
    };
    // Reject URL normalization of dot/traversal segments or a backslash before credentials are applied.
    if (value.includes("\\") || /(?:^|\/)\.{1,2}(?:\/|$)/.test(value) || value.includes("%"))
      throw new ConnectorError("invalidInput");
  } else {
    const match = /^([a-zA-Z0-9][a-zA-Z0-9_.-]{0,63})@([a-z0-9.-]+):([a-zA-Z0-9_./-]+)$/.exec(value);
    if (!match || !endpointHost(match[2])) throw new ConnectorError("invalidInput");
    target = { method: "ssh", username: match[1], host: match[2], port: 22, path: match[3], repository: value };
  }
  if (
    !Number.isSafeInteger(target.port) ||
    target.port < 1 ||
    target.port > 65535 ||
    !target.path ||
    target.path.split("/").some((part) => !pathPart.test(part) || part === "." || part === "..")
  )
    throw new ConnectorError("invalidInput");
  return target;
}
export function trustedHostKey(publicKey: unknown, expected: unknown) {
  if (
    typeof publicKey !== "string" ||
    typeof expected !== "string" ||
    publicKey.length > 8192 ||
    !/^SHA256:[A-Za-z0-9+/]{43}$/.test(expected)
  )
    throw new ConnectorError("invalidInput");
  const components = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)) ([A-Za-z0-9+/]+={0,2})$/.exec(
    publicKey.trim(),
  );
  if (!components) throw new ConnectorError("invalidInput");
  const parsed = utils.parseKey(components[1] + " " + components[2]);
  if (parsed instanceof Error || Array.isArray(parsed) || parsed.isPrivateKey() || parsed.type !== components[1])
    throw new ConnectorError("invalidInput");
  const bytes = parsed.getPublicSSH();
  const fingerprint = "SHA256:" + createHash("sha256").update(bytes).digest("base64").replace(/=+$/, "");
  if (fingerprint !== expected) throw new ConnectorError("hostKeyMismatch");
  return { hostKey: components[1] + " " + bytes.toString("base64"), fingerprint };
}

/** A reusable HTTPS login carries no target until a project supplies its repository. */
export function projectGitLogin(settings: ConnectorSettings) {
  return settings.method === "https" && !settings.repository;
}

/** A group must be explicitly granted. Never admit sibling namespaces, nested paths or a different transport. */
export function gitGroup(settings: ConnectorSettings) {
  if (settings.repositoryScope !== "group") return undefined;
  const source = parseGitEndpoint(settings.repository);
  if (!source.path.includes("/")) throw new ConnectorError("gitScope");
  return source.repository.slice(0, source.repository.lastIndexOf("/") + 1);
}
export function gitTarget(settings: ConnectorSettings, repository: unknown): ConnectorSettings {
  if (projectGitLogin(settings)) {
    const target = parseGitEndpoint(repository);
    if (target.method !== "https") throw new ConnectorError("gitScope");
    return { ...settings, repository: target.repository };
  }
  if (repository === settings.repository) return settings;
  const group = gitGroup(settings);
  if (
    !group ||
    typeof repository !== "string" ||
    !repository.startsWith(group) ||
    repository.slice(group.length).includes("/")
  )
    throw new ConnectorError("gitScope");
  const source = parseGitEndpoint(settings.repository);
  const target = parseGitEndpoint(repository);
  if (
    source.host !== target.host ||
    source.port !== target.port ||
    source.username !== target.username ||
    source.method !== target.method ||
    target.path.slice(0, target.path.lastIndexOf("/")) !== source.path.slice(0, source.path.lastIndexOf("/"))
  )
    throw new ConnectorError("gitScope");
  return { ...settings, repository };
}
export function gitSettings(policy: GitEndpointPolicy, values: ConnectorSettings): ConnectorSettings {
  if (values.method === "https") {
    if (
      typeof values.username !== "string" ||
      !/^[a-zA-Z0-9_][a-zA-Z0-9_.+-]{0,127}(?:@[a-zA-Z0-9][a-zA-Z0-9.-]{0,252})?$/.test(values.username)
    )
      throw new ConnectorError("gitUsername");
    if (projectGitLogin(values)) return { method: "https", username: values.username };
  }
  let endpoint: GitEndpoint;
  try {
    endpoint = parseGitEndpoint(values.repository);
  } catch {
    throw new ConnectorError("gitAddress");
  }
  const scope: ConnectorSettings = gitGroup(values) ? { repositoryScope: "group" } : {};
  policy.allows(endpoint);
  if (values.method !== endpoint.method) throw new ConnectorError("gitAddress");
  if (endpoint.method === "ssh") {
    const trust = trustedHostKey(values.hostKey, values.fingerprint);
    return { repository: endpoint.repository, method: "ssh", ...scope, ...trust };
  }
  return { repository: endpoint.repository, method: "https", ...scope, username: values.username };
}
export function gitCredentials(settings: ConnectorSettings, values: ConnectorSettings): ConnectorSettings {
  if (settings.method === "ssh") {
    if (!values.privateKey) throw new ConnectorError("credentialRequired");
    try {
      return { privateKey: normalizedSshKey(values.privateKey, values.passphrase ?? "") };
    } catch {
      throw new ConnectorError("invalidInput");
    }
  }
  if (!values.token || /\p{Cc}/u.test(values.token)) throw new ConnectorError("gitToken");
  return { token: values.token };
}
