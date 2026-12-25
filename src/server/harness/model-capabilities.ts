import type { HarnessModel } from "../../shared/harness/contracts.js";
import directory from "./creation-capabilities.json";

type Policy = { imageInput?: boolean; tools?: boolean; text?: boolean };
type Overrides = Map<string, Policy>;

/** Exact kind/model keys. Unknown models inherit the negotiated protocol, never a guessed name prefix. */
export function parseModelPolicies(raw: string | undefined): Overrides {
  const result: Overrides = new Map();
  if (!raw) return result;
  const values: unknown = JSON.parse(raw);
  if (!values || typeof values !== "object" || Array.isArray(values)) throw Error("Invalid Harness model dictionary");
  for (const [key, value] of Object.entries(values)) {
    if (
      !/^[a-z][a-z0-9-]*:[^\s]+$/.test(key) ||
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.entries(value).some(
        ([field, v]) => !["text", "tools", "imageInput"].includes(field) || typeof v !== "boolean",
      )
    )
      throw Error("Invalid Harness model policy");
    result.set(key, value);
  }
  return result;
}
const overrides = parseModelPolicies(process.env.PANDA_FORCE_MODEL_CAPABILITIES);
const defaults = new Map<string, Policy>(Object.entries(directory.models));
export function modelPolicy(kind: string, model: string, custom = overrides) {
  const key = kind + ":" + model;
  return { ...defaults.get(key), ...custom.get(key) };
}
export function describeModels(kind: string, models: HarnessModel[]) {
  return models.map((m) => {
    const policy = modelPolicy(kind, m.id);
    return {
      ...m,
      ...(policy.imageInput === undefined ? {} : { imageInput: m.imageInput !== false && policy.imageInput }),
      ...(policy.tools === false || policy.text === false ? { creationTools: false } : {}),
    };
  });
}
