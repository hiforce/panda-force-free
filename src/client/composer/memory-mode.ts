import type { Translate } from "../../shared/i18n/messages.js";
import { codexIcon } from "../core/codex-icons.js";
import type { ComposerMemoryMode } from "../contracts/harness.js";
import type { StateReader } from "../contracts/ownership.js";
import { messageAttributes, messageHtml, setMessageHtml } from "../i18n/index.js";
import { parseWorkbenchRoute } from "../navigation/workbench-route.js";

/** The privacy selection and its display follow a single new-session draft context. */
export function mountComposerMemoryMode(
  prompt: HTMLElement,
  state: Pick<StateReader<"composer">, "active" | "newSessionProjectId">,
  t: Translate,
): ComposerMemoryMode & { bind(onChange: () => void): void } {
  const memoryMode = document.createElement("div");
  memoryMode.className = "composer-memory-mode";
  memoryMode.hidden = true;
  setMessageHtml(
    memoryMode,
    `<button type="button" role="switch" class="composer-private-switch" aria-checked="false" ${messageAttributes("aria-label", "sessions.memoryModePrivate", {}, t)} ${messageAttributes("title", "sessions.memoryModePrivate", {}, t)}>
      <span class="pf-switch-track" aria-hidden="true"></span>
      ${codexIcon("lockKeyhole")}
      <span class="composer-private-label">${messageHtml("sessions.memoryModePrivate", {}, t)}</span>
    </button><span class="composer-private-active" hidden>${codexIcon("lockKeyhole")}${messageHtml("sessions.memoryPrivateActive", {}, t)}</span><span id="privateSessionHint" class="sr-only" hidden>${messageHtml("sessions.memoryPrivateHint", {}, t)}</span>`,
  );
  prompt.before(memoryMode);
  const privateMemory = memoryMode.querySelector<HTMLButtonElement>('[role="switch"]')!;
  const privateStatus = memoryMode.querySelector<HTMLElement>(".composer-private-active")!;
  const memoryHint = memoryMode.querySelector<HTMLElement>("#privateSessionHint")!;
  let draft: { context: string; selection: symbol } | undefined;
  const context = () => state.active?.id || "new:" + (state.newSessionProjectId || "personal");
  const privateDraft = () => !state.active && parseWorkbenchRoute().page === "new" && draft?.context === context();
  return {
    selected: privateDraft,
    sync(ready) {
      const { page } = parseWorkbenchRoute();
      const showSwitch = ready && !state.active && page === "new";
      const activePrivate = state.active?.memoryPrivate === true && page === "task";
      const selected = privateDraft();
      if (!selected) draft = undefined;
      memoryMode.hidden = !showSwitch && !activePrivate;
      privateMemory.hidden = !showSwitch;
      privateStatus.hidden = !activePrivate;
      privateMemory.setAttribute("aria-checked", String(selected));
      if (selected) privateMemory.setAttribute("aria-describedby", memoryHint.id);
      else privateMemory.removeAttribute("aria-describedby");
      memoryHint.hidden = !selected && !activePrivate;
    },
    startSelection(project) {
      return privateDraft() && (project || "personal") === (state.newSessionProjectId || "personal")
        ? draft?.selection
        : undefined;
    },
    started(selection) {
      if (draft?.selection === selection) draft = undefined;
    },
    bind(onChange) {
      privateMemory.onclick = () => {
        draft = privateDraft() ? undefined : { context: context(), selection: Symbol() };
        onChange();
      };
    },
  };
}
