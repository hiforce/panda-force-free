// @ts-check

import { parseLanguageHeader, readLocaleCookie, resolveLocale } from "../../shared/i18n/locale-policy.js";
/** @param {Pick<import("node:http").IncomingMessage, "headers">} req */
export function requestLocale(req) {
  return resolveLocale(
    readLocaleCookie(req.headers.cookie) || "system",
    parseLanguageHeader(req.headers["accept-language"]),
  );
}
