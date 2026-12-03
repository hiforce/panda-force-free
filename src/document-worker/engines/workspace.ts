import type { BuildInput } from "../../shared/builds/contracts.js";

export type EngineInput = Pick<BuildInput, "site" | "documents" | "project">;

export interface EngineWorkspace {
  dependencies: Readonly<Record<string, string>>;
  profileCss: string | null;
  root: string;
  toolchain: string;
  put(path: string, value: string | Uint8Array): Promise<void>;
  installed: { directory: string; entry: string | null } | null;
}
