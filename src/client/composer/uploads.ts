import type { ComposerAttachment } from "../../shared/data-contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { isMessageId } from "../../shared/i18n/message-id.js";
import type { ImagesPort, NoticesPort } from "../contracts/shell-ports.js";
import type { StateReader, StateWriter } from "../contracts/ownership.js";
import type { DomLookup } from "../contracts/platform.js";
import { errorText } from "../i18n/index.js";
import { errorMessage } from "../../shared/errors.js";
import { request as fetch } from "../core/http-client.js";
import { HttpJsonError } from "../core/http-json.js";
import { renderComposerAttachmentTray } from "./attachment-view.js";
import { attachmentDisplayUrl } from "../../shared/attachment-urls.js";
import { uploadSizeIssue, ATTACHMENT_MAX_COUNT, filesFromClipboard, readAttachmentReceipt } from "./attachments.js";
import { localImageUrl } from "../conversation-presentation/markdown-core.js";
import { creationSessionRoute } from "../navigation/creation-session-route.js";
interface ComposerUploadOptions {
  $: DomLookup;
  t: Translate;
  state: StateReader<"uploads">;
  mutations: StateWriter<"uploads">;
  openImageViewer: ImagesPort["openImageViewer"];
  addPersistentError: NoticesPort["addPersistentError"];
  onChange(): void;
  conversationMaterials?(): boolean;
  onAttachmentUpdated?(id: string, patch: Partial<ComposerAttachment>): void;
}

// Clipboard, drop and file-picker input share one upload and rendering path.
// Upload identity belongs to its original draft, even if navigation happens first.
export function createComposerUploads({
  $,
  t,
  state,
  openImageViewer,
  addPersistentError,
  onChange,
  mutations,
  conversationMaterials = () => false,
  onAttachmentUpdated,
}: ComposerUploadOptions) {
  function completeAttachment(id: string, patch: Partial<ComposerAttachment>) {
    onAttachmentUpdated?.(id, patch);
    if (state.composerAttachments.some((entry) => entry.id === id))
      mutations.edit("composerAttachments", (draft) => {
        const entry = draft.find((attachment) => attachment.id === id);
        if (entry) Object.assign(entry, patch, { id });
      });
  }
  function composerAttachmentsReady() {
    return state.composerAttachments.every((attachment) => attachment.status === "ready");
  }
  function renderComposerAttachments() {
    renderComposerAttachmentTray({
      host: $("#composerAttachments"),
      attachments: state.composerAttachments,
      t,
      source: (attachment) =>
        attachment.url ? attachmentDisplayUrl(attachment.url) : attachment.path ? localImageUrl(attachment.path) : "",
      preview: (source, attachment) => openImageViewer(source, attachment.name, attachment.url || attachment.path),
      remove: (id) => {
        mutations.set(
          "composerAttachments",
          state.composerAttachments.filter((value) => value.id !== id),
        );
        renderComposerAttachments();
        $("#prompt").focus();
      },
    });
    onChange();
  }
  function uploadComposerSource(name: string, load: () => Promise<File>) {
    const creation = Boolean(creationSessionRoute());
    const managed = conversationMaterials();
    // Capture the destination before an upload can outlive navigation to another draft.
    const destination: Record<string, string> = state.active?.cwd
      ? { cwd: state.active.cwd }
      : state.newSessionProjectId
        ? { projectId: state.newSessionProjectId }
        : { cwd: ($("#projectPath").textContent ?? "").replace(/^~/, state.config.home) || state.config.defaultCwd };
    if (state.composerAttachments.length >= ATTACHMENT_MAX_COUNT) {
      addPersistentError(t("composer.youCanAttachUpTo10Files"));
      return;
    }
    const attachment: ComposerAttachment = {
      id: crypto.randomUUID(),
      name,
      kind: "file",
      status: "uploading",
    };
    mutations.edit("composerAttachments", (draft) => draft.push(attachment));
    renderComposerAttachments();
    // Stable attachment identity updates its saved draft without changing another task.
    void (async () => {
      try {
        const file = await load();
        const issue = uploadSizeIssue(file.size);
        if (issue)
          throw new Error(
            issue === "empty" ? "errors.cannotUploadAnEmptyFile" : "composer.eachAttachmentMustBe25MibOrSmaller",
          );
        const query = new URLSearchParams({ name: file.name, ...(creation || managed ? {} : destination) });
        const response = await fetch(
          `${creation ? "/api/creation-materials" : managed ? "/api/chat-materials" : "/api/attachments"}?${query}`,
          {
            method: "POST",
            headers: { "content-type": "application/octet-stream" },
            body: file,
          },
        );
        completeAttachment(attachment.id, await readAttachmentReceipt(response, creation || managed));
      } catch (error) {
        const message =
          error instanceof HttpJsonError
            ? errorText(error.payload, t, creation || managed ? "creation.unavailable" : "common.uploadFailed")
            : errorMessage(error);
        completeAttachment(attachment.id, { status: "failed", error: message });
        if (state.composerAttachments.some((entry) => entry.id === attachment.id))
          addPersistentError(isMessageId(message) ? t(message) : message);
      }
      renderComposerAttachments();
    })();
  }
  function uploadComposerFiles(files: ArrayLike<File> | null) {
    for (const file of Array.from(files || [])) {
      const issue = uploadSizeIssue(file.size);
      if (issue) {
        addPersistentError(
          t(issue === "empty" ? "errors.cannotUploadAnEmptyFile" : "composer.eachAttachmentMustBe25MibOrSmaller"),
        );
        continue;
      }
      if (state.composerAttachments.length >= ATTACHMENT_MAX_COUNT) {
        addPersistentError(t("composer.youCanAttachUpTo10Files"));
        break;
      }
      uploadComposerSource(file.name, () => Promise.resolve(file));
    }
  }
  $("#composer").addEventListener("dragover", (event) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    $("#composer").classList.add("attachment-dragover");
  });
  $("#composer").addEventListener("dragleave", (event) => {
    if (!(event.relatedTarget instanceof Node) || !$("#composer").contains(event.relatedTarget))
      $("#composer").classList.remove("attachment-dragover");
  });
  $("#composer").addEventListener("drop", (event) => {
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    $("#composer").classList.remove("attachment-dragover");
    uploadComposerFiles(event.dataTransfer.files);
  });
  $("#prompt").addEventListener("paste", (event) => {
    const files = filesFromClipboard(event.clipboardData);
    if (files.length) {
      event.preventDefault();
      uploadComposerFiles(files);
    }
  });
  return { composerAttachmentsReady, renderComposerAttachments, uploadComposerFiles, uploadComposerSource };
}
