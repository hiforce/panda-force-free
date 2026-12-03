import type { I18nOptions, MessageCatalog } from "./contracts.js";
import type { Translate } from "./messages.js";
import { createInstance } from "i18next";
import ICU from "i18next-icu";
import { englishMessages } from "./catalogs.js";
import { createFormatters } from "./formatters.js";
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  isSupportedLocale,
  resolveLocale,
  validPreference,
} from "./locale-policy.js";
import { validateNamespace } from "./message-contract.js";

const messageParts = (resources: MessageCatalog, id: string): [string, string] | null => {
  for (const [namespace, messages] of Object.entries(resources))
    if (id.startsWith(namespace + ".") && Object.hasOwn(messages, id.slice(namespace.length + 1)))
      return [namespace, id.slice(namespace.length + 1)];
  return null;
};
const hasMessage = (resources: MessageCatalog, id: string) => Boolean(messageParts(resources, id));
// Resource stores are mutable inside the engine. Never share them across owners.
const copyCatalog = (messages: MessageCatalog): MessageCatalog =>
  Object.fromEntries(Object.entries(messages).map(([name, values]) => [name, { ...values }]));
export function createI18nRuntime({
  preference = "system",
  languages = [],
  registry = SUPPORTED_LOCALES,
  loaders = {},
  resources = {},
  persist = () => {},
  onMissing = () => {},
  onLoadError = () => {},
  timeZone,
}: I18nOptions = {}) {
  const engine = createInstance().use(ICU);
  const dictionaries = Object.fromEntries(
    Object.entries({ en: englishMessages, ...resources }).map(([code, messages]) => [code, copyCatalog(messages)]),
  );
  const coreMessages = copyCatalog(dictionaries.en);
  const loading = new Map<string, Promise<MessageCatalog | null>>();
  const listeners = new Set<(locale: string, preference: string) => void>();
  let browserLanguages = [...languages];
  let currentPreference = validPreference(preference, registry) ? preference : "system",
    generation = 0;
  let locale = dictionaries[resolveLocale(currentPreference, browserLanguages, registry)]
    ? resolveLocale(currentPreference, browserLanguages, registry)
    : "en";
  engine.init({
    initAsync: false,
    lng: locale,
    fallbackLng: "en",
    resources: Object.fromEntries(Object.entries(dictionaries).map(([code, messages]) => [code, messages])),
    ns: Object.keys(englishMessages),
    defaultNS: "common",
    keySeparator: false,
    interpolation: { escapeValue: false },
    i18nFormat: {
      bindI18nStore: "added",
      parseErrorHandler(error: unknown) {
        throw error;
      },
    },
    returnNull: false,
    returnEmptyString: false,
  });
  const format = createFormatters(() => ({ locale, timeZone }));
  function ensure(code: string): Promise<MessageCatalog | null> {
    if (dictionaries[code]) return Promise.resolve(dictionaries[code]);
    const load = loaders[code];
    if (!load) return Promise.resolve(null);
    const pending = loading.get(code);
    if (pending) return pending;
    const requested = Promise.resolve()
      .then(load)
      .then((payload) => {
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Invalid language pack");
        const messages = payload as Record<string, unknown>;
        if (isSupportedLocale(code)) {
          for (const [namespace, entries] of Object.entries(coreMessages)) {
            const translated = messages[namespace];
            if (
              !translated ||
              typeof translated !== "object" ||
              Object.keys(entries).some((key) => {
                const value: unknown = Reflect.get(translated, key);
                return typeof value !== "string" || !value.trim();
              })
            )
              throw new Error("Incomplete language pack");
          }
        }
        for (const [namespace, entries] of Object.entries(messages)) {
          if (!Object.hasOwn(dictionaries.en, namespace)) throw new Error("Unknown language namespace");
          validateNamespace(dictionaries.en[namespace], { [code]: entries });
        }

        // Namespace validation establishes a dictionary of string messages.
        const catalog = copyCatalog(messages as MessageCatalog);
        dictionaries[code] = catalog;
        for (const [namespace, values] of Object.entries(catalog))
          engine.addResourceBundle(code, namespace, values, true, true);
        return catalog;
      })
      .catch((error: unknown) => {
        onLoadError(code, error);
        return null;
      })
      .finally(() => loading.delete(code));
    loading.set(code, requested);
    return requested;
  }
  function t(id: unknown, values: Record<string, unknown> = {}) {
    if (typeof id !== "string") return String(id ?? "");
    const parts = messageParts(dictionaries[locale] || {}, id) || messageParts(dictionaries.en, id);
    if (!parts) {
      // Provider text is opaque. Only explicit message IDs enter translation.
      if (Object.keys(dictionaries.en).some((namespace) => id.startsWith(namespace + "."))) {
        onMissing(id, locale);
        return "Message unavailable";
      }
      return id;
    }
    const [namespace, key] = parts;
    try {
      return String(engine.t(key, { ...values, ns: namespace, lng: locale }));
    } catch (error) {
      onMissing(id, locale, error);
      try {
        return String(engine.t(key, { ...values, ns: namespace, lng: "en" }));
      } catch {
        return String(engine.t("messageUnavailable", { ns: "common", lng: "en" }));
      }
    }
  }
  const api = {
    t: t as Translate,
    format,
    get preference() {
      return currentPreference;
    },
    get locale() {
      return locale;
    },
    get direction() {
      return registry.find((entry) => entry.code === locale)?.direction || "ltr";
    },
    get locales() {
      return registry;
    },
    has: (id: string) => hasMessage(dictionaries.en, id),
    async setPreference(next: string, { save = true } = {}) {
      if (!validPreference(next, registry)) return false;
      const ticket = ++generation,
        target = resolveLocale(next, browserLanguages, registry);
      const available = await ensure(target);
      if (ticket !== generation) return false;
      currentPreference = next;
      locale = available ? target : DEFAULT_LOCALE;
      await engine.changeLanguage(locale);
      if (save) persist(next);
      for (const listener of listeners) listener(locale, currentPreference);
      return true;
    },
    setLanguages(next: readonly string[]) {
      browserLanguages = Array.isArray(next) ? [...next] : [];
      return api.setPreference(currentPreference, { save: false });
    },
    setTimeZone(next?: string) {
      new Intl.DateTimeFormat(locale, { timeZone: next });
      timeZone = next;
      for (const listener of listeners) listener(locale, currentPreference);
    },
    subscribe(listener: (locale: string, preference: string) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async registerNamespace(
      owner: string,
      { en, translations = {} }: { en: Record<string, string>; translations?: MessageCatalog },
    ) {
      if (!/^(?:plugin\.)[a-z][a-z0-9-]+$/.test(owner) || dictionaries.en[owner])
        throw new Error("Invalid or duplicate plugin namespace");
      validateNamespace(en, translations);
      if (Object.keys(translations).some((code) => !registry.some((entry) => entry.code === code)))
        throw new Error("Unknown plugin locale");
      en = { ...en };
      translations = Object.fromEntries(
        Object.entries(translations).map(([code, messages]) => [code, { ...messages }]),
      );
      dictionaries.en = { ...dictionaries.en, [owner]: en };
      engine.addResourceBundle("en", owner, en, true, false);
      for (const [code, messages] of Object.entries(translations)) {
        await ensure(code);
        dictionaries[code] = { ...(dictionaries[code] || {}), [owner]: messages };
        engine.addResourceBundle(code, owner, messages, true, false);
      }
    },
  };
  return Object.assign(api, { ready: api.setPreference(currentPreference, { save: false }) });
}
