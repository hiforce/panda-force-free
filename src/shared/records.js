// @ts-check

/** @param {unknown} value @returns {value is Record<string, unknown>} */
export function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** @param {unknown} value @returns {Record<string, unknown>} */
export function recordOrEmpty(value) {
  return isRecord(value) ? value : {};
}

/** @param {unknown} value @returns {string} */
export function textOrEmpty(value) {
  return typeof value === "string" ? value : "";
}
