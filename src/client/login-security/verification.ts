import type { Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../shared/html.js";
import { setMessageHtml } from "../i18n/index.js";
import { request } from "../core/http-client.js";
const decode = (s: string) =>
  Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (x) => x.charCodeAt(0));
const encode = (value: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(value)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
export interface Options {
  challenge?: string;
  credential?: string;
  totp?: boolean;
}
export const securityPath = "/api/personal/login-security";
export async function registerKey(o: { handle: string; challenge: string }) {
  const key = await navigator.credentials.create({
    publicKey: {
      challenge: decode(o.challenge),
      rp: { name: "PandaForce" },
      user: { id: decode(o.handle), name: "PandaForce " + o.handle.slice(0, 8), displayName: "PandaForce" },
      pubKeyCredParams: [{ alg: -7, type: "public-key" }],
      authenticatorSelection: { userVerification: "required" },
      attestation: "none",
      timeout: 90000,
    },
  });
  if (!(key instanceof PublicKeyCredential) || !(key.response instanceof AuthenticatorAttestationResponse))
    throw Error();
  const r = key.response;
  return {
    challenge: o.challenge,
    proof: {
      id: key.id,
      client: encode(r.clientDataJSON),
      auth: encode(r.getAuthenticatorData()),
      spki: encode(r.getPublicKey()!),
    },
  };
}
export async function sign(o: Options) {
  const key = await navigator.credentials.get({
    publicKey: {
      challenge: decode(o.challenge!),
      allowCredentials: [{ type: "public-key", id: decode(o.credential!) }],
      userVerification: "required",
      timeout: 90000,
    },
  });
  if (!(key instanceof PublicKeyCredential) || !(key.response instanceof AuthenticatorAssertionResponse)) throw Error();
  const r = key.response;
  return {
    challenge: o.challenge,
    proof: {
      id: key.id,
      client: encode(r.clientDataJSON),
      auth: encode(r.authenticatorData),
      signature: encode(r.signature),
    },
  };
}
function explanation(t: Translate, reason: string | null) {
  switch (reason) {
    case "legacy":
      return t("auth.verifyLegacy");
    case "missing":
      return t("auth.verifyMissing");
    case "device":
      return t("auth.verifyDevice");
    case "browser":
      return t("auth.verifyBrowser");
    case "region":
      return t("auth.verifyRegion");
    case "security":
      return t("auth.verifySecurity");
    case "sensitive":
      return t("auth.verifySensitive");
    default:
      return t("auth.verifyContinue");
  }
}
function ask(t: Translate, o?: Options, message = t("auth.verifyLogin"), reference?: string | null) {
  const dialog = document.createElement("dialog");
  dialog.className = "login-check sc-center";
  dialog.setAttribute("aria-label", t("auth.challenge"));
  dialog.setAttribute("aria-describedby", "login-check-reason");
  const code = reference && /^[A-F0-9]{12}$/.test(reference) ? t("auth.verifyReference", { reference }) : "";
  const title = !o ? t("auth.currentPassword") : o.totp ? t("auth.proofCode") : t("auth.backupOnly");
  setMessageHtml(
    dialog,
    `<form method="dialog"><h2>${e(t("auth.challenge"))}</h2>
 <p id="login-check-reason">${e(message)}</p>
 ${o?.credential ? `<button class="wb-button" formnovalidate value="key">${e(t("auth.usePasskey"))}</button>` : ""}
 <label class="wb-field">${e(title)}<input autofocus required type="password" maxlength="256" autocomplete="${o ? "one-time-code" : "current-password"}"></label>
 <div class="sc-line"><button class="wb-button" formnovalidate value="cancel" type="button">${e(t("auth.abortCheck"))}</button><button class="wb-button primary" value="check">${e(t("auth.verifyNow"))}</button></div>
 ${code ? `<small>${e(code)}</small>` : ""}</form>`,
  );
  document.body.append(dialog);
  dialog.querySelector('[value="cancel"]')!.addEventListener("click", () => dialog.close());
  dialog.querySelector('[value="key"]')?.addEventListener("click", (event) => {
    event.preventDefault();
    dialog.close("key");
  });
  dialog.querySelector('[value="check"]')!.addEventListener("click", (event) => {
    event.preventDefault();
    if (input.reportValidity()) dialog.close("check");
  });
  const input = dialog.querySelector("input")!;
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      if (input.value) dialog.close("check");
    }
  });
  return new Promise<string | null>((resolve) => {
    dialog.onclose = () => {
      const value = input.value;
      input.value = "";
      dialog.remove();
      resolve(dialog.returnValue === "key" ? null : dialog.returnValue === "check" ? value : "");
    };
    dialog.showModal();
  });
}
export async function proof(t: Translate, o: Options, message?: string, reference?: string | null) {
  const value = await ask(t, o, message, reference);
  if (value === null) return sign(o);
  if (!value) throw Error();
  return { proof: value };
}
export async function stepUp(t: Translate, reason: string | null, reference: string | null) {
  const message = explanation(t, reason);
  const password = await ask(t, undefined, message, reference);
  if (!password) return false;
  const send = (extra: object) =>
    request(securityPath, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "verify", password, ...extra }),
    });
  try {
    let response = await send({});
    if (response.status === 428) response = await send(await proof(t, await response.json(), message, reference));
    if (response.ok) return true;
  } catch {
    return false;
  }
  window.alert(t("auth.verificationFailed"));
  return false;
}
