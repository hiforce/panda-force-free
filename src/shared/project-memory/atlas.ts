import type { MemoryEntityKind } from "./graph.js";

export const memoryAtlasTopics = [
  "people",
  "food",
  "clothing",
  "home",
  "travel",
  "work",
  "interests",
  "other",
] as const;
export type MemoryAtlasTopic = (typeof memoryAtlasTopics)[number];

export type MemoryAtlasKind = MemoryEntityKind | "event" | "episode" | "fact" | "preference" | "decision";
