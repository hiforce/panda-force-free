import type { Formatters } from "./contracts.js";

interface FormatterTypes {
  ListFormat: Intl.ListFormat;
  NumberFormat: Intl.NumberFormat;
  DateTimeFormat: Intl.DateTimeFormat;
  RelativeTimeFormat: Intl.RelativeTimeFormat;
  Collator: Intl.Collator;
}
interface FormatterOptions {
  ListFormat: Intl.ListFormatOptions;
  NumberFormat: Intl.NumberFormatOptions;
  DateTimeFormat: Intl.DateTimeFormatOptions;
  RelativeTimeFormat: Intl.RelativeTimeFormatOptions;
  Collator: Intl.CollatorOptions;
}
type FormatterName = keyof FormatterTypes;
type FormatterFactory = {
  [K in FormatterName]: (locale: string, settings: FormatterOptions[K] | undefined) => FormatterTypes[K];
};

const factories: FormatterFactory = {
  ListFormat: (locale, settings) => new Intl.ListFormat(locale, settings),
  NumberFormat: (locale, settings) => new Intl.NumberFormat(locale, settings),
  DateTimeFormat: (locale, settings) => new Intl.DateTimeFormat(locale, settings),
  RelativeTimeFormat: (locale, settings) => new Intl.RelativeTimeFormat(locale, settings),
  Collator: (locale, settings) => new Intl.Collator(locale, settings),
};

export function createFormatters(context: () => { locale?: string; timeZone?: string }): Readonly<Formatters> {
  const cache = new Map<string, FormatterTypes[FormatterName]>();
  function cached<K extends FormatterName>(type: K, options?: FormatterOptions[K]): FormatterTypes[K] {
    const { locale = "en", timeZone } = context();
    const settings = type === "DateTimeFormat" && timeZone ? { timeZone, ...options } : options;
    const key = JSON.stringify([type, locale, settings === undefined ? {} : settings]);
    const existing = cache.get(key);
    // Each key starts with the formatter name used by its factory.
    if (existing) return existing as FormatterTypes[K];
    if (cache.size >= 64) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    const formatter = factories[type](locale, settings);
    cache.set(key, formatter);
    return formatter;
  }

  return Object.freeze<Formatters>({
    list: (values, options) => cached("ListFormat", { style: "long", type: "conjunction", ...options }).format(values),
    number: (value, options) => cached("NumberFormat", options).format(value),
    percent: (value, options) => cached("NumberFormat", { style: "percent", ...options }).format(value),
    currency: (value, currency, options) =>
      cached("NumberFormat", { style: "currency", currency, ...options }).format(value),
    dateTime: (value, options) =>
      cached("DateTimeFormat", options).format(typeof value === "string" ? Number(value) : value),
    relativeTime: (value, unit, options) =>
      cached("RelativeTimeFormat", { numeric: "auto", style: "short", ...options }).format(value, unit),
    compare: (left, right) => cached("Collator", { sensitivity: "base", numeric: true }).compare(left, right),
    duration: (milliseconds) => {
      const seconds = Math.max(1, Math.round(milliseconds / 1000)),
        minutes = Math.floor(seconds / 60),
        rest = seconds % 60;
      const unit = (value: number, name: "minute" | "second") =>
        cached("NumberFormat", { style: "unit", unit: name, unitDisplay: "narrow" }).format(value);
      return minutes
        ? [unit(minutes, "minute"), ...(rest ? [unit(rest, "second")] : [])].join(" ")
        : unit(seconds, "second");
    },
  });
}
