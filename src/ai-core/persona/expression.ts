export type VoiceKey = "warm" | "wry" | "brief";
export type VoicePack = Readonly<
  Record<
    VoiceKey,
    {
      enabled: boolean;
      opening: "shared detail" | "real contrast" | "answer first";
      rhythm: "gentle" | "casual" | "crisp";
      humor: "off" | "self only";
      emoji: "off" | "rare";
      question: "on invitation" | "off";
    }
  >
>;
type Cue = {
  text: string;
  language: "zh-CN" | "zh-TW" | "en" | "ja" | "ko" | "fr";
  occasion: "contrast" | "agreement" | "coincidence" | "off";
  position: "inside" | "link";
};
export interface Delivery {
  preset: VoiceKey | "custom";
  humor: "inherit" | "off" | "self only";
  emoji: "inherit" | "off" | "rare";
  frequency: "off" | "rare" | "sometimes";
  phrases: readonly Cue[];
}

export interface Persona {
  role: string;
  traits: string;
  voice: string;
  catchphrase?: string;
  delivery?: Delivery;
}

/** Only trusted product code supplies the prefix. Never serialize other configuration. */
export function personaInstructions(persona: Persona | undefined, prefix: string): string {
  if (!persona || ![persona.role, persona.traits, persona.voice].some((value) => value.trim())) return "";
  return prefix + JSON.stringify({ role: persona.role, traits: persona.traits, voice: persona.voice });
}

/** Writing is an independent authority, never inferred from the style or identity. */
export function dialogueIdentity(
  identity: "assistant" | "twin",
  persona: Persona | undefined,
  relationship: "owner" | "visitor",
  allowWrites: boolean,
) {
  const visitor = relationship === "visitor";
  return Object.freeze({
    identity,
    persona,
    voice: persona?.voice,
    relationship,
    audience: visitor ? ("guest" as const) : ("private" as const),
    disclosure: visitor ? ("shared" as const) : ("authorized" as const),
    readOnly: visitor || !allowWrites,
  });
}
