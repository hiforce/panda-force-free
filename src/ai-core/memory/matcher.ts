import { memoryKey } from "./organization.js";
export function wordMatcher(query: string) {
  const bounded = `-${query}-`;
  return (value: string) => bounded.includes(`-${value}-`);
}

// Shared with project-memory projection. The supplied key is already normalized.
export function memoryMatcher(prompt: string) {
  const query = memoryKey(prompt.replace(/[^\p{L}\p{N}_.-]+/gu, " "));
  if (!query) return null;
  const matches = wordMatcher(query);
  return (value: string) => (/[\u0080-\u{10FFFF}]/u.test(value) ? query.includes(value) : matches(value));
}
