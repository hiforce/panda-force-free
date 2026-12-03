import {
  skillPinId,
  skillPinInput,
  type SkillWorkspaceCommand,
  type SkillWorkspaceSnapshot,
} from "../../shared/skill-workspace/model.js";
import type { WorkspaceDialogMode } from "./dialog-views.js";

type CategoryEditor = Extract<WorkspaceDialogMode, { kind: "edit" }>;

export type DialogOutcome =
  | { kind: "page"; mode: WorkspaceDialogMode }
  | { kind: "close" }
  | { kind: "focus-pin"; pin: string; direction: -1 | 1 };

export interface DialogCommand {
  kind: "command";
  command: SkillWorkspaceCommand;
  after?: DialogOutcome;
}

type DialogAction =
  | DialogCommand
  | DialogOutcome
  | { kind: "submit" | "retry" | "edit-category" }
  | { kind: "browse" | "open-skill"; id: string };

export function saveCategory(draft: CategoryEditor, newId: () => string): DialogCommand | undefined {
  const en = draft.name.en.trim();
  const zh = draft.name["zh-CN"].trim();
  const hk = draft.name["zh-HK"]?.trim() ?? "";
  const tw = draft.name["zh-TW"]?.trim() ?? "";
  const fallback = en || zh || hk || tw;
  if (!fallback) return;
  return {
    kind: "command",
    command: {
      type: draft.id ? "rename-category" : "create-category",
      id: draft.id ?? newId(),
      name: { en: en || fallback, "zh-CN": zh || fallback, "zh-HK": hk, "zh-TW": tw },
    },
    after: { kind: "page", mode: draft.returnTo ?? { kind: "categories" } },
  };
}

export function categorize(mode: WorkspaceDialogMode, id: string, checked: boolean) {
  if (mode.kind !== "assign") return;
  mode.selected = checked ? [...new Set([...mode.selected, id])] : mode.selected.filter((entry) => entry !== id);
}

export function pinCategory(snapshot: SkillWorkspaceSnapshot, id: string, checked: boolean): DialogCommand {
  const pins = snapshot.pins.filter((pin) => pin.kind !== "category" || pin.id !== id).map(skillPinInput);
  return { kind: "command", command: { type: "pins", pins: checked ? [...pins, { kind: "category", id }] : pins } };
}

function movePin(snapshot: SkillWorkspaceSnapshot, index: number, direction: number): DialogCommand | undefined {
  const next = index + direction;
  const pins = snapshot.pins.map(skillPinInput);
  if (!(direction === -1 || direction === 1) || !Number.isInteger(index) || !pins[index] || !pins[next]) return;
  [pins[index], pins[next]] = [pins[next], pins[index]];
  return {
    kind: "command",
    command: { type: "pins", pins },
    after: { kind: "focus-pin", pin: skillPinId(pins[next]), direction },
  };
}

export function dialogAction(
  data: DOMStringMap,
  mode: WorkspaceDialogMode,
  snapshot: SkillWorkspaceSnapshot,
): DialogAction | undefined {
  if (data.skillsCategory) return { kind: "browse", id: data.skillsCategory };
  if (data.skillsKey) return { kind: "open-skill", id: data.skillsKey };
  switch (data.skillsAction) {
    case "save-category":
      return { kind: "submit" };
    case "close":
    case "retry":
      return { kind: data.skillsAction };
    case "pins":
    case "categories":
      return { kind: "page", mode: { kind: data.skillsAction } };
    case "new-category":
      return { kind: "edit-category" };
    case "confirm-delete":
      if (mode.kind === "delete")
        return {
          kind: "command",
          command: { type: "delete-category", id: mode.id },
          after: { kind: "page", mode: { kind: "categories" } },
        };
      return;
    case "restore":
      return { kind: "command", command: { type: "reset-pins" } };
    case "save-assignment":
      if (mode.kind === "assign")
        return {
          kind: "command",
          command: { type: "assign", key: mode.item.key, categoryIds: mode.selected, replaceDefaults: true },
          after: { kind: "close" },
        };
      return;
  }
  if (data.skillsEditCategory) {
    const category = snapshot.categories.find((entry) => entry.id === data.skillsEditCategory);
    if (category)
      return { kind: "page", mode: { kind: "edit", id: category.id, name: { ...category.name } } };
    return;
  }
  if (data.skillsDeleteCategory) return { kind: "page", mode: { kind: "delete", id: data.skillsDeleteCategory } };
  if (data.skillsUnpin) {
    const pins = snapshot.pins.filter((pin) => skillPinId(pin) !== data.skillsUnpin).map(skillPinInput);
    return { kind: "command", command: { type: "pins", pins } };
  }
  if (data.skillsMove) return movePin(snapshot, Number(data.skillsMove), Number(data.direction));
}
