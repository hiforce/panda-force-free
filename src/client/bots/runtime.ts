import { createBotSettings } from "./settings.js";
import { createBotWorkspace } from "./workspace.js";

export const botPageFactories = { bots: createBotSettings, botWorkspace: createBotWorkspace };
