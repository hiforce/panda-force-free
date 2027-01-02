import { memoryCredentialPattern, memoryControlPattern } from "../memory/candidates.js";
export const lookupPrefix = "LOOKUP_";
export function validMarker(value: string) {
  return value.startsWith(lookupPrefix) && /^[a-f0-9]{32}:$/.test(value.slice(lookupPrefix.length));
}
export function unsafe(s: string) {
  return (
    s.includes(lookupPrefix) ||
    memoryCredentialPattern.test(s) ||
    memoryControlPattern.test(s.replace(/[\n\r\t]/gu, ""))
  );
}
