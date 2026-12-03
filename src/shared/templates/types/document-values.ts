import type { DocumentLayoutTemplate } from "./contracts.js";
import type { PortableTemplateManifest } from "../portable/contracts.js";
import { templateAssert } from "../portable/errors.js";
import {
  templateChoice,
  templateField,
  templateList,
  templateObject,
  templateText,
  templateUnique,
} from "../portable/validation.js";

/** Both document formats share the same namespace for input slots and manifest parameters. */
export function documentTemplateFields(value: unknown, manifest: PortableTemplateManifest) {
  const contentSlots = templateList(
    value,
    (entry) => {
      const slot = templateObject(entry, ["id", "kind", "default"]);
      return {
        id: templateField(slot.id),
        kind: templateChoice(slot.kind, ["rich-text", "plain-text"]),
        default: templateText(slot.default, 64000, true),
      };
    },
    64,
  );
  templateUnique(contentSlots, (slot) => slot.id);
  const allowed = new Set(manifest.parameters.map((parameter) => parameter.id));
  for (const { id } of contentSlots) {
    templateAssert(!allowed.has(id));
    allowed.add(id);
  }
  return { contentSlots, allowed };
}

export function validateDocumentPlaceholders(
  text: string,
  allowed: ReadonlySet<string>,
  unknown: "invalidPayload" | "unknownPlaceholder",
) {
  for (const match of text.matchAll(/\{\{([^{}]*)\}\}/g)) templateAssert(allowed.has(match[1]!), unknown);
  templateAssert(!text.replace(/\{\{[^{}]*\}\}/g, "").includes("{{"), "invalidPayload");
}

/** One value contract feeds native rich text and Markdown projections without reinterpreting inserted values. */
export function documentTemplateValues(
  model: Pick<DocumentLayoutTemplate, "contentSlots">,
  manifest: PortableTemplateManifest,
  input: unknown,
) {
  const parameters = new Map(manifest.parameters.map((parameter) => [parameter.id, parameter])),
    slots = new Map(model.contentSlots.map((slot) => [slot.id, slot]));
  const values = templateObject(input, [...parameters.keys(), ...slots.keys()]),
    resolved = new Map<string, { value: string; rich: boolean }>();
  for (const slot of model.contentSlots) {
    const value = values[slot.id] === undefined ? slot.default : templateText(values[slot.id], 64000, true);
    resolved.set(slot.id, { value, rich: slot.kind === "rich-text" });
  }
  for (const parameter of manifest.parameters) {
    const value = Object.hasOwn(values, parameter.id) ? values[parameter.id] : parameter.default;
    if (value === undefined) {
      templateAssert(!parameter.required, "invalidParameters");
      resolved.set(parameter.id, { value: "", rich: false });
      continue;
    }
    if (parameter.type === "text")
      resolved.set(parameter.id, {
        value: templateText(value, parameter.maxLength ?? 16000, !parameter.required),
        rich: false,
      });
    if (parameter.type === "choice") {
      templateAssert(
        typeof value === "string" && parameter.options.some((item) => item.value === value),
        "invalidParameters",
      );
      resolved.set(parameter.id, { value, rich: false });
    }
    if (parameter.type === "boolean") {
      templateAssert(typeof value === "boolean", "invalidParameters");
      resolved.set(parameter.id, { value: String(value), rich: false });
    }
    if (parameter.type === "number") {
      templateAssert(
        typeof value === "number" &&
          Number.isFinite(value) &&
          (parameter.minimum === undefined || value >= parameter.minimum) &&
          (parameter.maximum === undefined || value <= parameter.maximum),
        "invalidParameters",
      );
      resolved.set(parameter.id, { value: String(value), rich: false });
    }
  }
  return resolved;
}
