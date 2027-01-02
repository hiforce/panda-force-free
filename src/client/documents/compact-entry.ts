import { compactDocument } from "./compact.js";

// Entry point for the isolated frame only. Never loaded in the application shell.
Object.defineProperty(globalThis, "compactDocument", { value: compactDocument });
