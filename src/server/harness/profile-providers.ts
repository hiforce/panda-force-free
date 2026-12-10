import { antigravityProfileProvider } from "./antigravity-profile.js";
import { codexProfileProvider } from "./codex-profile-provider.js";
import { grokProfileProvider } from "./grok-profile.js";
import { minimaxProfileProvider } from "./minimax-profile.js";
import { claudeProfileProvider } from "./claude-profile.js";
import type { HarnessProfileProvider } from "./profile-provider.js";
import { qwenCodeProfileProvider } from "./qwen-code-profile.js";
import { zcodeProfileProvider } from "./zcode-profile.js";

/** Composition root: only reviewed application code can register executable adapters. */
export const harnessProfileProviders: readonly HarnessProfileProvider[] = [
  codexProfileProvider,
  grokProfileProvider,
  zcodeProfileProvider,
  antigravityProfileProvider,
  claudeProfileProvider,
  minimaxProfileProvider,
  qwenCodeProfileProvider,
];
