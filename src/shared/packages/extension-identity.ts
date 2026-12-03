/** Stable identity rules used by extension packages and frozen references to those packages. */
export function isExtensionRecord(value: unknown, fields: readonly string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    Object.keys(value).every((key) => fields.includes(key))
  );
}

export function isExtensionId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(value) &&
    value.length >= 3 &&
    value.length <= 40 &&
    value !== "panda" &&
    !value.startsWith("panda.") &&
    !value.startsWith("panda-")
  );
}

export function isExtensionVersion(value: unknown): value is string {
  return typeof value === "string" && /^(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})$/.test(value);
}
