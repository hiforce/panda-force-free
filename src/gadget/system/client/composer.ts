import manifest from "../composer/manifest.json";
import type { GadgetManifest } from "../../../shared/gadget/contracts.js";
import type { ComposerCapability, ComposerTools, ComposerToolsMount } from "../../sdk/client/capabilities.js";
import type { ClientGadgetRegistry, GadgetContext } from "../../../client/gadget/contracts.js";
import { setMessageHtml } from "../../../client/i18n/index.js";
import { gt } from "../../../client/gadget/messages.js";
import { reportDiagnostic } from "../../../shared/diagnostics.js";

import type { Translate } from "../../../shared/i18n/messages.js";

export interface ComposerView {
  frame(t: Translate, prompt: string): string;
  refresh(root: HTMLElement, t: Translate): void;
  disclosure(
    form: HTMLFormElement,
    t: Translate,
    identity: string | undefined,
    scope: string,
  ): {
    refresh(): void;
    dispose(): void;
  };
}

const presentation = ({ t, locale }: GadgetContext) => ({ t, locale });

export function register(registry: ClientGadgetRegistry, view: ComposerView) {
  registry.register(manifest as GadgetManifest, {
    mount(root, initial) {
      let context = initial,
        live = true,
        generation = 0,
        loading = false,
        unavailable = false,
        reload = false,
        automaticRetries = 0,
        composing = false,
        deferred: ComposerToolsMount | null = null,
        retryTimer: ReturnType<typeof setTimeout> | undefined,
        composer: ComposerTools | null = null;
      let disclosure: ReturnType<ComposerView["disclosure"]> | null = null;
      const access = context.capability<ComposerCapability>("panda.composer").open(),
        project = access.project,
        draft = access.draft,
        pendingSkills: unknown[] = [];
      let flushing = false;
      function status() {
        if (composer || !live) return;
        const saved = draft(),
          textarea = root.querySelector<HTMLTextAreaElement>("textarea")!;
        view.refresh(root, context.t);
        textarea.disabled = saved.pending;
        root.querySelector<HTMLButtonElement>("[data-gd-skills]")!.disabled = true;
        root.querySelector<HTMLButtonElement>("[data-gd-project]")!.disabled = true;
        root.querySelector("[data-gd-project-title]")!.textContent =
          project === "personal" ? context.t("creative.personal") : access.projectTitle() || project;
        const send = root.querySelector<HTMLButtonElement>("[data-gd-start]")!;
        send.disabled = saved.pending || saved.hasSkills || pendingSkills.length > 0;
        root.querySelector<HTMLElement>("[data-gd-status]")!.hidden = false;
        root.querySelector("[data-gd-notice]")!.textContent = gt(
          context.t,
          unavailable ? "toolsUnavailable" : "toolsLoading",
        );
        const retry = root.querySelector<HTMLButtonElement>("[data-gd-retry]")!;
        retry.hidden = !unavailable;
        retry.disabled = loading;
        retry.textContent = context.t(reload ? "common.reloadWorkspace" : "common.retry");
      }
      function shell() {
        disclosure?.dispose();
        setMessageHtml(root, view.frame(context.t, draft().prompt));
        disclosure = view.disclosure(
          root.querySelector<HTMLFormElement>("form")!,
          context.t,
          access.identity,
          "entry:" + project,
        );
        const textarea = root.querySelector<HTMLTextAreaElement>("textarea")!;
        textarea.oninput = () => access.savePrompt(textarea.value);
        textarea.addEventListener("compositionstart", () => {
          composing = true;
        });
        textarea.addEventListener("compositionend", () => {
          composing = false;
          access.savePrompt(textarea.value);
          if (deferred) attach(deferred);
        });
        textarea.onkeydown = (event) => {
          if (!event.isComposing && !composing && (event.ctrlKey || event.metaKey) && event.key === "Enter") {
            event.preventDefault();
            root.querySelector("form")!.requestSubmit();
          }
        };
        root.querySelector<HTMLButtonElement>("[data-gd-retry]")!.onclick = () =>
          reload ? location.reload() : void load();
        root.querySelector("form")!.onsubmit = (event) => {
          event.preventDefault();
          const value = draft();
          if (!live || composer || value.pending || value.hasSkills || pendingSkills.length) return;
          if (!value.prompt.trim()) {
            textarea.focus();
            return;
          }
          access.startTask(value.prompt);
          access.savePrompt("");
          if (live) textarea.value = "";
        };
        status();
      }
      async function flush() {
        if (flushing || !composer) return;
        flushing = true;
        try {
          while (pendingSkills.length && live) await composer.select(pendingSkills.shift());
        } finally {
          flushing = false;
        }
      }
      function attach(loaded: ComposerToolsMount) {
        if (!live || composer) return;
        if (composing) {
          deferred = loaded;
          return;
        }
        deferred = null;
        const input = root.querySelector<HTMLTextAreaElement>("textarea")!,
          focused = document.activeElement === input,
          start = input.selectionStart,
          end = input.selectionEnd;
        disclosure?.dispose();
        disclosure = null;
        composer = loaded.mount(root, presentation(context));
        if (focused) {
          const next = root.querySelector<HTMLTextAreaElement>("textarea")!;
          next.focus({ preventScroll: true });
          next.setSelectionRange(start, end);
        }
        void flush();
      }
      function failed(error: unknown, retryable: boolean) {
        reportDiagnostic("composer-tools", error);
        unavailable = true;
        reload = !retryable;
        if (retryable && automaticRetries++ < 1) retryTimer = setTimeout(() => void load(), 500);
      }
      async function load() {
        if (loading || !live || composer) return;
        const ticket = ++generation;
        loading = true;
        unavailable = false;
        status();
        clearTimeout(retryTimer);
        try {
          const loaded = await access.loadTools();
          if (!live || ticket !== generation) return;
          if ("error" in loaded) failed(loaded.error, loaded.retryable);
          else attach(loaded);
        } catch (error) {
          if (!live || ticket !== generation) return;
          failed(error, false);
        } finally {
          loading = false;
          status();
        }
      }
      context.events.subscribe("creation.skill-selected", (value) => {
        if (pendingSkills.length < 64) pendingSkills.push(value);
        if (composer) void flush();
        else {
          status();
          void load();
        }
      });
      shell();
      void load();
      return {
        update(next: GadgetContext) {
          context = next;
          disclosure?.refresh();
          if (composer) composer.update(presentation(next));
          else status();
        },
        dispose() {
          disclosure?.dispose();
          live = false;
          generation++;
          clearTimeout(retryTimer);
          composer?.dispose();
        },
      };
    },
  });
}
