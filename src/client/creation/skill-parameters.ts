import { skillText } from "./skill-views.js";
import type { SkillDefinition } from "../../shared/skills/contracts.js";
import type { CreationSkillSelection } from "../../shared/creation/contracts.js";
import { escapeHtml as e } from "../../shared/html.js";
function labelText(text: Readonly<Record<string, string>>) {
  return skillText(text) || "";
}
export function readSkillParameters(
  host: HTMLElement,
  selections: CreationSkillSelection[],
  definitionFor: (selection: CreationSkillSelection) => SkillDefinition | undefined,
) {
  for (const node of host.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-skill-parameter]")) {
    const index = Number(node.dataset.skillIndex),
      id = node.dataset.skillParameter!,
      selected = selections[index],
      parameter = selected && definitionFor(selected)?.parameters.find((value) => value.id === id);
    if (!selected || !parameter) continue;
    const values = { ...selected.parameters };
    if (parameter.type === "boolean") values[id] = (node as HTMLInputElement).checked;
    else if (!node.value) delete values[id];
    else values[id] = parameter.type === "number" ? Number(node.value) : node.value;
    selections[index] = { ...selected, parameters: values };
  }
}
export function skillParameters(
  definition: SkillDefinition | undefined,
  selected: CreationSkillSelection,
  index: number,
) {
  return (definition?.parameters ?? [])
    .map((parameter) => {
      const attributes = `data-skill-index="${index}" data-skill-parameter="${e(parameter.id)}"`,
        value = selected.parameters[parameter.id],
        label = e(labelText(parameter.label));
      if (parameter.type === "boolean")
        return `<label class="wb-choice"><input type="checkbox" ${attributes} ${value === true ? "checked" : ""}>${label}</label>`;
      const required = parameter.required ? "required" : "",
        control =
          parameter.type === "choice"
            ? `<select ${attributes} ${required}><option value=""></option>${parameter.options.map((option) => `<option value="${e(option.value)}" ${value === option.value ? "selected" : ""}>${e(labelText(option.label))}</option>`).join("")}</select>`
            : `<input ${attributes} type="${parameter.type === "number" ? "number" : "text"}" value="${e(value === undefined ? "" : String(value))}" ${required} ${parameter.type === "text" ? `maxlength="${parameter.maxLength ?? 8000}"` : `step="any" ${parameter.minimum === undefined ? "" : `min="${parameter.minimum}"`} ${parameter.maximum === undefined ? "" : `max="${parameter.maximum}"`}`}>`;
      return `<label class="wb-field"><span>${label}</span>${control}</label>`;
    })
    .join("");
}
