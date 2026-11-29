export const memoryEntityKinds = [
  "person",
  "organization",
  "place",
  "project",
  "document",
  "artifact",
  "topic",
] as const;
export type MemoryEntityKind = (typeof memoryEntityKinds)[number];

export const memoryGraphRoles = [
  "about",
  "participant",
  "destination",
  "tookPlaceAt",
  "locatedIn",
  "responsible",
  "member",
  "family",
  "parentOf",
  "maintainer",
  "supports",
  "dependsOn",
  "supersedes",
] as const;
export type MemoryGraphRole = (typeof memoryGraphRoles)[number];

export type MemoryEntityMention =
  | { kind: "person"; label: string; author: true }
  | { kind: MemoryEntityKind; label: string; identity?: string; aliases?: string[]; author?: never };

export const memoryEventStatuses = ["planned", "occurred", "cancelled"] as const;
export type MemoryEventStatus = (typeof memoryEventStatuses)[number];

export interface MemoryGraphAssertion {
  /** Omitted when the assertion is a role of the enclosing record or event. */
  subject?: MemoryEntityMention;
  role: MemoryGraphRole;
  object: MemoryEntityMention;
  quote: string;
}

export interface MemoryEventState {
  status: MemoryEventStatus;
  /** The author's own wording can carry a relative or partial event time. */
  time?: string;
  /** Only an explicit, unambiguous calendar date is normalized here. */
  date?: string;
}

export interface MemoryGraphEvidence {
  event?: MemoryEventState;
  assertions: MemoryGraphAssertion[];
}
