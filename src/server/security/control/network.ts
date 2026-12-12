import { BlockList, isIP } from "node:net";
import type { IncomingMessage } from "node:http";
import type { AccessRules } from "../../../shared/security-center.js";

function address(value: string) {
  const clean = value.trim().toLowerCase();
  if (clean.includes("%")) return "";
  if (clean.startsWith("::ffff:") && isIP(clean.slice(7)) === 4) return clean.slice(7);
  return isIP(clean) ? clean : "";
}

export function ranges(values: readonly string[]) {
  const list = new BlockList();
  for (const raw of values) {
    const [host, prefix, extra] = raw.split("/");
    const ip = address(host ?? "");
    const bits = isIP(ip) === 6 ? 128 : 32;
    if (!ip || extra !== undefined || (prefix !== undefined && !/^[1-9]\d{0,2}$/.test(prefix)))
      throw new Error("invalidNetwork");
    const size = prefix === undefined ? bits : Number(prefix);
    if (size > bits) throw new Error("invalidNetwork");
    list.addSubnet(ip, size, bits === 128 ? "ipv6" : "ipv4");
  }
  return (ip: string) => !!ip && list.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
}

const internal = ranges(["127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "::1", "fc00::/7"]);

export function networkAllows(policy: AccessRules, ip: string) {
  if (policy.network === "open") return true;
  if (!ip) return false;
  return policy.network === "private" ? internal(ip) : ranges(policy.ranges)(ip);
}

export function validNetworks(input: string[]) {
  try {
    ranges(input);
    return true;
  } catch {
    return false;
  }
}

/** Only an operator may establish proxy trust. A missing client hop is never treated as a private source. */
export function clientAddressResolver(trusted: string[]) {
  const proxy = ranges(trusted);
  return (req: IncomingMessage) => {
    const peer = address(req.socket.remoteAddress ?? "");
    const forwarded = req.headers["x-forwarded-for"];
    if (!proxy(peer)) {
      if (forwarded || req.headers.forwarded || req.headers["x-real-ip"]) return "";
      return peer;
    }
    if (typeof forwarded !== "string" || forwarded.length > 2048) return "";
    for (const hop of forwarded.split(",").reverse()) {
      const ip = address(hop);
      if (!ip) return "";
      if (!proxy(ip)) return ip;
    }
    return "";
  };
}
