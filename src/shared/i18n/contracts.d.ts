export type SupportedLocale = "en" | "zh-CN" | "zh-HK" | "zh-TW";
export interface LocaleDescriptor {
  code: string;
  name: string;
  direction: string;
  formatLocale?: string;
}
export type MessageCatalog = Record<string, Record<string, string>>;
export interface I18nOptions {
  preference?: string;
  languages?: readonly string[];
  registry?: readonly LocaleDescriptor[];
  resources?: Record<string, MessageCatalog>;
  loaders?: Record<string, () => Promise<unknown>>;
  persist?: (preference: string) => void;
  onMissing?: (id: string, locale: string, error?: unknown) => void;
  onLoadError?: (locale: string, error: unknown) => void;
  timeZone?: string;
}
export interface BrowserI18nOptions extends I18nOptions {
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  document?: Document | null;
}
export interface Formatters {
  list(values: readonly string[], options?: Intl.ListFormatOptions): string;
  number(value: number, options?: Intl.NumberFormatOptions): string;
  percent(value: number, options?: Intl.NumberFormatOptions): string;
  currency(value: number, currency: string, options?: Intl.NumberFormatOptions): string;
  dateTime(value: number | string | Date, options?: Intl.DateTimeFormatOptions): string;
  relativeTime(value: number, unit: Intl.RelativeTimeFormatUnit, options?: Intl.RelativeTimeFormatOptions): string;
  compare(left: string, right: string): number;
  duration(milliseconds: number): string;
}
