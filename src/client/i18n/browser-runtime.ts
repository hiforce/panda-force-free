import type { BrowserI18nOptions } from "../../shared/i18n/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { staticAssetUrl } from "../core/static-assets.js";
import { escapeHtml as escapeMessage } from "../../shared/html.js";
import {
  LOCALE_PREFERENCE_KEY,
  readLocaleCookie,
  SUPPORTED_LOCALES,
  validPreference,
} from "../../shared/i18n/locale-policy.js";
import { createI18nRuntime } from "../../shared/i18n/runtime.js";
import { englishMessages } from "../../shared/i18n/catalogs.js";
import { sanitizeInterfaceHtml } from "../core/html-safety.js";
import { requestJson } from "../core/http-json.js";
import {
  clearMessageBinding,
  createMessageBindings,
  translateBinding,
  type BindingRoot,
  type MessageTarget,
  type MessageValues,
} from "./bindings.js";

type RuntimeCore = Omit<ReturnType<typeof createI18nRuntime>, "ready"> & {
  bindings: ReturnType<typeof createMessageBindings>;
};
interface BrowserRuntime extends RuntimeCore {
  ready: Promise<BrowserRuntime>;
  dispose(): void;
}

function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}
function cookieOf(doc: Document | null) {
  try {
    return doc?.cookie || "";
  } catch {
    return "";
  }
}

const SLOT = Symbol.for("PandaForce.browserI18n");
const browser = globalThis as typeof globalThis & { [SLOT]?: BrowserRuntime | null };
const messageOwners = new WeakMap<Translate, RuntimeCore["bindings"]>();
const compatibleOwners = new WeakSet<BrowserRuntime>();
const requiredMessages = Object.entries(englishMessages).flatMap(([namespace, messages]) =>
  Object.keys(messages).map((key) => namespace + "." + key),
);
export function createI18n({
  storage = defaultStorage(),
  languages = globalThis.navigator?.languages || [],
  document: doc = globalThis.document,
  ...options
}: BrowserI18nOptions = {}): BrowserRuntime {
  const registry = options.registry || SUPPORTED_LOCALES;
  let stored: string | null | undefined;
  try {
    stored = storage?.getItem?.(LOCALE_PREFERENCE_KEY);
  } catch {}
  const preference =
    readLocaleCookie(cookieOf(doc), registry) ||
    (typeof stored === "string" && validPreference(stored, registry) ? stored : "system");
  const persist = (value: string) => {
    try {
      storage?.setItem?.(LOCALE_PREFERENCE_KEY, value);
    } catch {}
    try {
      if (doc)
        doc.cookie = `${LOCALE_PREFERENCE_KEY}=${encodeURIComponent(value)}; Path=/; Max-Age=31536000; SameSite=Lax${globalThis.location?.protocol === "https:" ? "; Secure" : ""}`;
    } catch {}
  };
  const loaders = Object.fromEntries(
    (options.registry || SUPPORTED_LOCALES)
      .filter((entry) => entry.code !== "en")
      .map((entry) => [
        entry.code,
        async () => {
          const version = typeof PANDA_LOCALE_VERSION === "undefined" ? "development" : PANDA_LOCALE_VERSION;
          return requestJson(staticAssetUrl(`/locales/${entry.code}.json?v=${version}`), {
            signal: AbortSignal.timeout(8000),
            cache: "force-cache",
          });
        },
      ]),
  );
  const messages = createI18nRuntime({ preference, languages, persist, loaders, ...options });
  const runtime: RuntimeCore = Object.assign(messages, { bindings: createMessageBindings(messages) });
  messageOwners.set(runtime.t, runtime.bindings);
  runtime.subscribe(() => {
    if (doc?.documentElement) {
      doc.documentElement.lang = runtime.locale;
      doc.documentElement.dir = runtime.direction;
    }
  });
  const events = doc?.defaultView;
  const languageChanged = () =>
    runtime.preference === "system" && runtime.setLanguages(events?.navigator?.languages || languages);
  const storageChanged = (event: StorageEvent) => {
    if (event.key === LOCALE_PREFERENCE_KEY && (event.newValue === null || validPreference(event.newValue, registry)))
      void runtime.setPreference(event.newValue || "system", { save: false });
  };
  events?.addEventListener("languagechange", languageChanged);
  events?.addEventListener("storage", storageChanged);
  function dispose() {
    runtime.bindings.disconnect();
    events?.removeEventListener("languagechange", languageChanged);
    events?.removeEventListener("storage", storageChanged);
  }
  const ready = messages.ready.then(() => {
    if (doc?.documentElement) {
      doc.documentElement.lang = runtime.locale;
      doc.documentElement.dir = runtime.direction;
    }
    if (typeof stored === "string" && validPreference(stored, registry) && !readLocaleCookie(cookieOf(doc), registry))
      persist(stored);
    return owner;
  });
  const owner: BrowserRuntime = Object.assign(runtime, { ready, dispose });
  return owner;
}
export function getBrowserI18n(): BrowserRuntime {
  const existing = browser[SLOT];
  // An older login bundle can initialize this slot before an upgraded workspace loads.
  // Validate each owner once; checking every message on every render would be wasteful.
  let runtime = existing;
  if (
    existing &&
    !compatibleOwners.has(existing) &&
    (!requiredMessages.every((id) => existing.has?.(id)) ||
      !SUPPORTED_LOCALES.every((entry) => existing.locales?.some((locale) => locale.code === entry.code)))
  ) {
    existing.dispose?.();
    runtime = null;
  }
  if (!runtime) runtime = browser[SLOT] = createI18n();
  compatibleOwners.add(runtime);
  messageOwners.set(runtime.t, runtime.bindings);
  // One owner shared by separately loaded entry bundles and the regression API.
  globalThis.__pandaForceI18n = runtime;
  return runtime;
}
export function localizeText(element: MessageTarget, id: string, values?: MessageValues, t = getBrowserI18n().t) {
  const bindings = messageOwners.get(t);
  if (bindings) bindings.text(element, id, values);
  else if (element) element.textContent = translateBinding(t, id, values);
}
export function localizeAttribute(
  element: MessageTarget,
  name: string,
  id: string,
  values?: MessageValues,
  t = getBrowserI18n().t,
) {
  const bindings = messageOwners.get(t);
  if (bindings) bindings.attribute(element, name, id, values);
  else element?.setAttribute(name, translateBinding(t, id, values));
}
export function bindMessages(root: BindingRoot | null | undefined) {
  getBrowserI18n().bindings.bind(root);
}
export { LOCALE_PREFERENCE_KEY as LOCALE_STORAGE_KEY, SUPPORTED_LOCALES };

export function setMessageHtml(element: MessageTarget, html: unknown) {
  if (!element) return "";
  clearMessageBinding(element, "text");
  const clean = sanitizeInterfaceHtml(html, element.ownerDocument?.defaultView);
  element.innerHTML = clean;
  if (clean.includes("data-pf-")) bindMessages(element);
  return clean;
}

export { setOpaqueAttribute, setOpaqueText } from "./bindings.js";

// Only application-owned IDs become bindings. Provider text stays opaque.
export function messageHtml(id: string, values: MessageValues = {}, t = getBrowserI18n().t) {
  return `<span data-pf-message="${escapeMessage(id)}" data-pf-values="${escapeMessage(JSON.stringify(values))}">${escapeMessage(translateBinding(t, id, values))}</span>`;
}

export function messageAttributes(name: string, id: string, values: MessageValues = {}, t = getBrowserI18n().t) {
  if (!["title", "placeholder", "aria-label", "data-tooltip"].includes(name))
    throw new Error("Unsupported message attribute");
  return `${name}="${escapeMessage(translateBinding(t, id, values))}" data-pf-${name}="${escapeMessage(id)}" data-pf-values="${escapeMessage(JSON.stringify(values))}"`;
}
