import { closestElement } from "../core/dom.js";
import type { createAnchoredMenu } from "../ui/anchored-menu.js";
import type { RuntimeEdit } from "./settings-form-view.js";
import type { RuntimeSettingsDrafts } from "./settings-drafts.js";

interface SettingsSurface {
  host: HTMLElement;
  lifetime: AbortController;
  busy: boolean;
}

interface Interactions {
  click(event: MouseEvent): void;
  capture(): RuntimeEdit | undefined;
  render(): void;
  save(): void;
  discover(): void;
  drafts: RuntimeSettingsDrafts;
}

/** Event delegation keeps controls independent of the runtime controller's asynchronous operations. */
export function bindHarnessSettingsInteractions(page: SettingsSurface, actions: Interactions) {
  const { host, lifetime } = page;
  const { signal } = lifetime;
  host.addEventListener("click", actions.click, { signal });
  host.addEventListener(
    "input",
    (event) => {
      if (!page.busy && closestElement(".harness-form", event.target)) actions.capture();
    },
    { signal },
  );
  host.addEventListener(
    "change",
    (event) => {
      if (page.busy) return;
      const profileChanged = closestElement('select[name="profileId"]', event.target);
      const modelChanged = closestElement('select[name="model"]', event.target);
      if (!profileChanged && !modelChanged) return;
      const edit = actions.capture();
      if (profileChanged && edit) {
        edit.value.modelConnectorId = undefined;
        edit.value.creationEnabled = undefined;
        edit.value.creationImageUnderstanding = undefined;
        edit.value.model = "";
        edit.value.effort = "";
        actions.discover();
      } else if (modelChanged && edit) {
        const source = edit.runtime ?? edit.preview;
        if (source) actions.drafts.changeModel(source, edit.value);
      }
      actions.render();
    },
    { signal },
  );
  host.addEventListener(
    "submit",
    (event) => {
      if (!closestElement(".harness-form", event.target)) return;
      event.preventDefault();
      if (!page.busy) actions.save();
    },
    { signal },
  );
}

export function bindHarnessMenuActions(host: HTMLElement, click: (event: MouseEvent) => void) {
  // The shared anchored menu leaves the scrolling settings content while open.
  for (const button of host.querySelectorAll<HTMLButtonElement>(".harness-action-menu button")) button.onclick = click;
}

export function toggleHarnessMenu(
  host: HTMLElement,
  controller: ReturnType<typeof createAnchoredMenu>,
  button: HTMLButtonElement,
  id: string,
) {
  const menu = host.querySelector<HTMLElement>(`[data-harness-menu="${CSS.escape(id)}"]`);
  if (menu) controller.toggle(button, menu);
  else controller.close(true);
}

export function focusHarnessHeading(host: HTMLElement) {
  host.closest(".settings-content")?.scrollTo({ top: 0 });
  host.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
}

export function focusHarnessList(host: HTMLElement, previous: RuntimeSettingsDrafts["selection"]) {
  const selector = typeof previous === "string" ? `[data-runtime-id="${CSS.escape(previous)}"]` : "[data-harness-add]";
  host.querySelector<HTMLElement>(selector)?.focus();
}
