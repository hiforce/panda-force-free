import type { IncomingMessage } from "node:http";
import { randomUUID } from "node:crypto";
import { ranges } from "../../security/control/network.js";
import { requestLocale } from "../../i18n/request-locale.js";
import type { LocalUserRepository } from "../users/contracts.js";
import type { LocalAccountMail } from "../users/mail.js";
import type { Reason } from "./state.js";
export function regionLookup(raw: string | undefined) {
  const groups = (raw || "")
    .split(";")
    .filter(Boolean)
    .map((entry) => {
      const [region, ...cidrs] = entry.split(",");
      if (!region || !/^[-A-Za-z0-9_]{1,32}$/.test(region) || !cidrs.length) throw Error("Invalid login region");
      return { region, test: ranges(cidrs) };
    });
  return (ip: string) => (ip ? (groups.find((g) => g.test(ip))?.region ?? "") : "");
}
export function alertSender(repository: LocalUserRepository, mail: LocalAccountMail) {
  return async (user: string, reason: Reason, address: string, req: IncomingMessage) => {
    const config = await repository.settings();
    if (!config.smtp) return;
    const to = user === "installation" ? config.administratorEmail?.email : (await repository.get(user))?.username;
    if (!to) return;
    await mail.securityNotice(
      { id: randomUUID(), to, locale: requestLocale(req), reason, address },
      AbortSignal.timeout(12000),
    );
  };
}
