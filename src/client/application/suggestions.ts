import {
  isMessageId,
  localizeAttribute,
  localizeText,
  messageHtml,
  setMessageHtml,
  setOpaqueText,
} from "../i18n/index.js";

import { findElement, requireElement } from "../core/dom.js";
import { searchLocalFiles } from "../workspace/local-api.js";
import { httpErrorText } from "../i18n/errors.js";

import { codexIcon } from "../core/codex-icons.js";
import { applyComposerSuggestion, getComposerAutocomplete } from "../composer/suggestion-tokens.js";
import { slashCommandCatalog } from "./command-catalog.js";

import type { AutocompleteState, Suggestion } from "../../shared/data-contracts.js";
import type { CommandsPort, SuggestionsPort } from "../contracts/composer-ports.js";
import type { FeatureOptions } from "./ports.js";

type SuggestionsOptions = FeatureOptions<
  "viewUpdates" | "mutations" | "$" | "escapeHtml" | "state" | "titleOf" | "shortPath" | "t",
  "workspace" | "models" | "composer" | "notices",
  "suggestions"
> & {
  submitNativeSlashCommand: CommandsPort["submitNativeSlashCommand"];
};
type AutocompleteMatch = NonNullable<ReturnType<typeof getComposerAutocomplete>>;

function fileSuggestion(item: Awaited<ReturnType<typeof searchLocalFiles>>["items"][number]): Suggestion {
  const parts = item.path.split("/");
  return {
    id: `${item.kind}:${item.path}`,
    source: item.kind,
    path: item.path,
    title: parts.at(-1) || item.path,
    description: parts.length > 1 ? parts.slice(0, -1).join("/") : "",
    descriptionKey: parts.length > 1 ? null : item.kind === "folder" ? "common.folder" : "common.file",
    icon: item.kind === "folder" ? "folderOpen" : "file",
  };
}

function renderAutocompleteMenu(
  options: Pick<SuggestionsOptions, "$" | "t" | "escapeHtml">,
  autocompleteState: AutocompleteState,
  select: (index: number) => void,
) {
  const { $, t, escapeHtml } = options;
  const menu = $("#composerAutocomplete"),
    items = autocompleteState.items;
  setMessageHtml(menu, "");
  menu.dataset.type = autocompleteState.match?.type || "";
  localizeAttribute(
    menu,
    "aria-label",
    autocompleteState.match?.type === "slash" ? "composer.slashMenu" : "composer.mentionMenu",
    undefined,
    t,
  );
  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "autocomplete-empty";
    const message = autocompleteState.message;
    if (message && typeof message === "object") localizeText(empty, message.messageId, undefined, t);
    else if (message) setOpaqueText(empty, message);
    else
      localizeText(
        empty,
        autocompleteState.match?.type === "mention" ? "composer.typeFileSearch" : "composer.noCommands",
        undefined,
        t,
      );
    menu.append(empty);
  } else
    for (const [index, item] of items.entries()) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "autocomplete-item" + (index === autocompleteState.selected ? " selected" : "");
      button.dataset.autocompleteId = item.id;
      button.role = "option";
      button.setAttribute("aria-selected", String(index === autocompleteState.selected));
      setMessageHtml(
        button,
        `${codexIcon(item.icon || "file")}<span class="autocomplete-copy"><strong class="autocomplete-title">${autocompleteState.match?.type === "slash" || item.source === "action" ? messageHtml(item.title, undefined, t) : escapeHtml(item.title)}</strong><small class="autocomplete-description">${autocompleteState.match?.type === "slash" || item.source === "action" ? messageHtml(item.description ?? "", undefined, t) : item.descriptionKey ? messageHtml(item.descriptionKey, item.descriptionValues, t) : escapeHtml(item.description)}</small></span>`,
      );
      button.onpointerdown = (event) => event.preventDefault();
      button.onclick = () => select(index);
      menu.append(button);
    }
  menu.hidden = false;
}

function chooseSlashSuggestion(options: SuggestionsOptions, item: Suggestion) {
  const { composerPort, modelsPort, noticesPort, workspacePort, viewUpdates, state, $, t, submitNativeSlashCommand } =
    options;
  if (item.kind === "native") {
    void submitNativeSlashCommand(state.active, item.id);
    return;
  }
  switch (item.id) {
    case "init":
      noticesPort.toast(t("composer.initBridgeRequired"));
      return;
    case "goal":
      if (state.active) {
        $("#prompt").value = "/goal ";
        viewUpdates.request("composerLayout");
      } else noticesPort.toast(t("workbench.startATaskFirst"));
      return;
    case "plan":
      composerPort.setPlanMode(!state.planMode);
      $("#prompt").value = "";
      viewUpdates.request("composerLayout");
      return;
  }
  $("#prompt").value = "";
  viewUpdates.request("composerLayout");
  switch (item.id) {
    case "model":
    case "reasoning":
      modelsPort.openModelMenu();
      break;
    case "project":
      workspacePort.openFolderPicker();
      break;
    case "mcp":
      noticesPort.toast(t("composer.mcpSurfaceRequired"));
      break;
    case "status":
      noticesPort.toast(
        state.active?.id ? t("composer.taskIdentity", { id: state.active.id }) : t("composer.noActiveTask"),
      );
      break;
  }
}

// Own autocomplete requests and matching while the menu and command dispatcher handle presentation and actions.
export function assembleSuggestions(options: SuggestionsOptions): SuggestionsPort {
  const { $, t, escapeHtml, state, mutations, viewUpdates, workspacePort, titleOf, shortPath } = options;
  const autocompleteState: AutocompleteState = {
    match: null,
    items: [],
    selected: 0,
    requestId: 0,
    message: "",
  };

  function closeComposerAutocomplete() {
    const menu = $("#composerAutocomplete");
    autocompleteState.requestId++;
    menu.hidden = true;
    menu.replaceChildren();
    delete menu.dataset.type;
    autocompleteState.match = null;
    autocompleteState.items = [];
    autocompleteState.selected = 0;
    autocompleteState.message = "";
  }

  function renderComposerAutocomplete() {
    renderAutocompleteMenu(options, autocompleteState, selectComposerAutocomplete);
  }
  function currentComposerCwd() {
    if (state.projectless && !state.active) return "";
    const path = state.active?.cwd || $("#projectPath").textContent || state.config.defaultCwd;
    return path.startsWith("~") ? state.config.home + path.slice(1) : path;
  }
  async function searchMentionSuggestions(match: AutocompleteMatch) {
    const query = match.query.trim(),
      requestId = ++autocompleteState.requestId;
    if (!query) {
      autocompleteState.items = [];
      autocompleteState.message = {
        messageId: state.projectless && !state.active ? "composer.chooseProjectMention" : "composer.typeFileSearch",
      };
      renderComposerAutocomplete();
      return;
    }
    const tasks = state.threads
        .filter((thread) => titleOf(thread).toLowerCase().includes(query.toLowerCase()))
        .slice(0, 5)
        .map<Suggestion>((thread) => ({
          id: `task:${thread.id}`,
          source: "task",
          threadId: thread.id,
          title: titleOf(thread),
          description: shortPath(thread.cwd),
          descriptionKey: "composer.taskPath",
          descriptionValues: { path: shortPath(thread.cwd) },
          icon: "messageSquare",
        })),
      cwd = currentComposerCwd();
    if (!cwd) {
      autocompleteState.items = [
        {
          id: "choose-project",
          source: "action",
          title: "composer.chooseProject",
          description: "composer.selectProjectMention",
          icon: "folderOpen",
        },
        ...tasks,
      ];
      autocompleteState.selected = 0;
      autocompleteState.message = "";
      renderComposerAutocomplete();
      return;
    }
    autocompleteState.items = [];
    autocompleteState.message = { messageId: "composer.searchingFiles" };
    renderComposerAutocomplete();
    try {
      const data = await searchLocalFiles(cwd, query);
      if (
        requestId !== autocompleteState.requestId ||
        autocompleteState.match?.type !== "mention" ||
        autocompleteState.match.query !== match.query
      )
        return;
      const files = (data.items || []).map(fileSuggestion);
      autocompleteState.items = [...files, ...tasks];
      autocompleteState.selected = 0;
      autocompleteState.message = autocompleteState.items.length ? "" : { messageId: "composer.noFileResults" };
      renderComposerAutocomplete();
    } catch (error) {
      if (requestId !== autocompleteState.requestId) return;
      autocompleteState.items = tasks;
      autocompleteState.message = tasks.length ? "" : httpErrorText(error, t, "errors.couldNotLoadFiles");
      renderComposerAutocomplete();
    }
  }
  function updateComposerAutocomplete() {
    const input = $("#prompt"),
      match = getComposerAutocomplete(input.value, input.selectionStart ?? input.value.length);
    if (!match) {
      closeComposerAutocomplete();
      return;
    }
    autocompleteState.match = match;
    autocompleteState.selected = 0;
    if (match.type === "slash") {
      autocompleteState.requestId++;
      const query = match.query.trim().toLowerCase();
      autocompleteState.items = slashCommandCatalog.filter(
        (item) =>
          (!item.requiresThread || state.active) &&
          (item.id.includes(query) ||
            (isMessageId(item.title) ? t(item.title) : item.title).toLowerCase().includes(query)),
      );
      autocompleteState.message = "";
      renderComposerAutocomplete();
      return;
    }
    searchMentionSuggestions(match);
  }
  function moveComposerAutocomplete(delta: number) {
    if (!autocompleteState.items.length) return;
    autocompleteState.selected =
      (autocompleteState.selected + delta + autocompleteState.items.length) % autocompleteState.items.length;
    renderComposerAutocomplete();
  }

  function applyAutocompleteToken(match: NonNullable<AutocompleteState["match"]>, replacement: string) {
    const input = $("#prompt"),
      result = applyComposerSuggestion(input.value, match, replacement);
    input.value = result.text;
    input.setSelectionRange(result.cursor, result.cursor);
    viewUpdates.request("composerLayout");
  }
  function renderContextTray() {
    const tray = $("#composerContextTray");
    setMessageHtml(tray, "");
    for (const mention of state.composerMentions) {
      const chip = document.createElement("div");
      chip.className = "composer-context-chip";
      chip.dataset.contextId = mention.id;
      setMessageHtml(
        chip,
        `${codexIcon(mention.icon || "file")}<span>${escapeHtml(mention.title)}</span><button type="button" aria-label="Remove ${escapeHtml(mention.title)}">${codexIcon("x")}</button>`,
      );
      localizeAttribute(
        findElement("button", chip),
        "aria-label",
        "composer.removeSuggestion",
        { title: mention.title },
        t,
      );
      requireElement("button", chip).onclick = () => {
        mutations.set(
          "composerMentions",
          state.composerMentions.filter((item) => item.id !== mention.id),
        );
        renderContextTray();
      };
      tray.append(chip);
    }
    tray.hidden = !state.composerMentions.length;
    viewUpdates.request("composerDraft");
  }
  function selectComposerAutocomplete(index = autocompleteState.selected) {
    const item = autocompleteState.items[index];
    const match = autocompleteState.match;
    if (!item || !match) return;
    if (item.source === "action" && item.id === "choose-project") {
      closeComposerAutocomplete();
      workspacePort.openFolderPicker();
    } else if (item.source === "file" || item.source === "folder" || item.source === "task") {
      applyAutocompleteToken(match, `@${item.source === "task" ? item.title : item.path}`);
      if (!state.composerMentions.some((mention) => mention.id === item.id))
        mutations.edit("composerMentions", (record) => record.push({ ...item }));
      renderContextTray();
      closeComposerAutocomplete();
    } else {
      closeComposerAutocomplete();
      chooseSlashSuggestion(options, item);
    }
    requestAnimationFrame(() => $("#prompt").focus());
  }
  return {
    closeComposerAutocomplete,
    renderContextTray,
    updateComposerAutocomplete,
    moveComposerAutocomplete,
    selectComposerAutocomplete,
  };
}
