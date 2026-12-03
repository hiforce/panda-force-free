export function formatActivityAge(
  timestamp: number | string | null | undefined,
  { now = Date.now(), locale = "en" } = {},
) {
  if (!Number.isFinite(Number(timestamp)) || Number(timestamp) <= 0) return "";
  const seconds = Math.max(0, now / 1000 - Number(timestamp));
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
  if (seconds < 60) return format.format(0, "second");
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 31536000],
    ["month", 2592000],
    ["week", 604800],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ];
  for (const [unit, size] of units) {
    if (seconds >= size) return format.format(-Math.floor(seconds / size), unit);
  }
}
