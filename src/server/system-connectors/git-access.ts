import { networkInterfaces } from "node:os";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import type { GitAccess } from "../../shared/connectors/git-access.js";
import { isRecord } from "../../shared/records.js";
import { publicBotAddress } from "../bots/network.js";
import type { RecordStore } from "../storage-records/contracts.js";
import { ConnectorError } from "./errors.js";

const id = "installation:git-outbound-policy";
const privateRanges = new BlockList();
privateRanges.addSubnet("10.0.0.0", 8);
privateRanges.addSubnet("172.16.0.0", 12);
privateRanges.addSubnet("192.168.0.0", 16);
privateRanges.addSubnet("fc00::", 7, "ipv6");
const denied = (): never => {
  throw new ConnectorError("gitEndpoint", 403);
};
const invalid = (): never => {
  throw new ConnectorError("invalidInput");
};
const port = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 65535;
function pair(text: unknown): string {
  if (typeof text !== "string") return invalid();
  const m = /^([a-z0-9][a-z0-9.-]{0,251}[a-z0-9]|[a-z0-9]):([1-9]\d{0,4})$/i.exec(text);
  if (!m || m[1].includes("..") || !port(Number(m[2]))) return invalid();
  return text.toLowerCase();
}
function parse(input: unknown): GitAccess {
  if (
    !isRecord(input) ||
    !Number.isSafeInteger(input.revision) ||
    typeof input.revision !== "number" ||
    input.revision < 0 ||
    (input.mode !== "public" && input.mode !== "private" && input.mode !== "strict") ||
    !Array.isArray(input.ports) ||
    input.ports.length > 128 ||
    !input.ports.every(port) ||
    !Array.isArray(input.trusted) ||
    input.trusted.length > 128
  )
    return invalid();
  return {
    mode: input.mode,
    ports: [...new Set(input.ports)],
    trusted: [...new Set(input.trusted.map(pair))],
    revision: input.revision,
    managed: false,
  };
}
export class GitAccessStore {
  constructor(
    private readonly store: RecordStore,
    private readonly initial: string[],
    private readonly managed: boolean,
    private readonly resolve = async (host: string) => (await lookup(host, { all: true })).map((a) => a.address),
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}
  async read(): Promise<GitAccess> {
    const row = this.managed ? null : await this.store.read(id);
    if (row) return parse(JSON.parse(row.data));
    return {
      mode: this.managed ? "strict" : "public",
      ports: [],
      trusted: this.managed ? this.initial : [],
      revision: 0,
      managed: this.managed,
    };
  }
  async save(input: unknown) {
    if (this.managed) throw new ConnectorError("forbidden");
    const next = parse(input);
    return this.store.transaction(async (tx) => {
      const old = await tx.get(id);
      if ((old?.revision ?? 0) !== next.revision) throw new ConnectorError("conflict");
      next.revision++;
      await tx.put(
        {
          id,
          owner: "installation",
          kind: "git-outbound-policy",
          revision: next.revision,
          data: JSON.stringify(next),
          updatedAt: Date.now(),
        },
        old?.revision ?? null,
      );
      return next;
    });
  }
  async address(target: { host: string; port: number }, preview = false) {
    const rule = await this.read();
    const host = target.host;
    const trusted = rule.trusted.includes(host + ":" + target.port);
    if (
      rule.managed ||
      (!preview && !trusted && (rule.mode === "strict" || (rule.ports.length && !rule.ports.includes(target.port))))
    )
      return denied();
    if (/(^|\.)(localhost|svc|cluster\.local|metadata\.google\.internal)$/.test(host) || !host.includes("."))
      return denied();
    const addresses = await this.resolve(host).catch(() => {
      throw new ConnectorError("verificationFailed");
    });
    if (!addresses.length) return denied();
    const local = new Set(
      Object.values(networkInterfaces()).flatMap((entries) => entries?.map((entry) => entry.address) ?? []),
    );
    if (this.env.KUBERNETES_SERVICE_HOST) {
      for (const [key, value] of Object.entries(this.env)) if (key.endsWith("_SERVICE_HOST") && value) local.add(value);
    }
    for (const ip of addresses) {
      if (
        local.has(ip) ||
        ip === "168.63.129.16" ||
        ip === "100.100.100.200" ||
        ip === "192.0.0.192" ||
        ip.startsWith("192.88.99.")
      )
        return denied();
      if (publicBotAddress(ip)) continue;
      if (!trusted && !preview && rule.mode !== "private") return denied();
      if (
        !privateRanges.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4") ||
        (ip.includes(".") && isIP(ip) === 6) ||
        ip.toLowerCase() === "fd00:ec2::254"
      )
        return denied();
    }
    return addresses.find((a) => isIP(a) === 4) ?? addresses[0]!;
  }
}
