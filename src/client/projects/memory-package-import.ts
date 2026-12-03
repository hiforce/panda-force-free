import type { Translate } from "../../shared/i18n/messages.js";
import {
  memoryPackageExtension,
  memoryPackageUploadMaxBytes,
  type MemoryArchiveImport,
  type MemoryArchivePreview,
  type MemoryPackageTransfer,
  type MemoryPackageUpload,
} from "../../shared/project-memory/archive.js";
import { pmfMinimumBytes } from "../../shared/project-memory/pmf-envelope.js";
import { isRecord } from "../../shared/records.js";
import { request } from "../core/http-client.js";
import { decodeBase64Url } from "../encryption-keys/key-store.js";
import type { runtimeRequest } from "../runtime-access/request.js";
import { attachMemoryImportView, memoryImportSummary } from "./memory-package-import-view.js";
import { memoryPackageQueue } from "./memory-package-queue.js";
import { memoryPackageReceipts } from "./memory-package-receipts.js";
import {
  readMemoryPackageEnvelope,
  readMemoryPackageRecipient,
  unwrapMemoryPackageKey,
  uploadMemoryPackage,
} from "./memory-package-transfer.js";

type ImportState = {
  selected?: File;
  addressing?: Awaited<ReturnType<typeof readMemoryPackageRecipient>>;
  uploadId?: string;
  remoteMode: boolean;
  remoteTask?: MemoryPackageTransfer;
  unlocked?: string;
  transfer?: AbortController;
  preview?: MemoryArchivePreview;
  busy: boolean;
};

type ImportSession = {
  dialog: HTMLDialogElement;
  signal: AbortSignal;
  api: ReturnType<typeof runtimeRequest>;
  project: string;
  t: Translate;
  changed(): void;
};

function uploadsRemotely(state: ImportState) {
  return state.remoteTask ? state.remoteTask.state === "uploading" : state.remoteMode && !state.uploadId;
}

async function prepareUpload(
  api: ImportSession["api"],
  state: ImportState,
  endpoint: string,
  candidate: File,
  signal: AbortSignal,
) {
  if (state.uploadId) {
    try {
      return await api<MemoryPackageUpload>(
        endpoint + "?" + new URLSearchParams({ upload: state.uploadId }),
        "GET",
        undefined,
        signal,
      );
    } catch (error) {
      if (!isRecord(error) || error.code !== "notFound") throw error;
    }
  }
  const next = await api<MemoryPackageUpload>(endpoint, "POST", { name: candidate.name, size: candidate.size }, signal);
  state.uploadId = next.id;
  return next;
}

type ReviewContext = Pick<ImportSession, "api" | "signal" | "t"> & {
  state: ImportState;
  path: string;
  uploadPath: string;
  view: ReturnType<typeof attachMemoryImportView>;
  controls(): void;
  clearSelection(): void;
  refreshQueue(): Promise<void>;
};

async function reviewMemoryPackage(context: ReviewContext) {
  const { state, view, t, api, path, uploadPath } = context;
  const candidate = state.selected;
  const current = new AbortController();
  const signal = AbortSignal.any([current.signal, context.signal]);
  const passphrase = view.passphrase();
  state.preview = undefined;
  view.clearPreview();

  let result: MemoryArchivePreview;
  try {
    const cloud = uploadsRemotely(state);
    const addressing = state.addressing;
    const canUnlock = candidate ? !cloud : state.remoteTask?.state === "awaiting-key";
    if (canUnlock && addressing?.recipient) {
      const key = await unwrapMemoryPackageKey(addressing.recipient, addressing.wrapped, passphrase, t);
      signal.throwIfAborted();
      state.unlocked = key;
    }
    if (candidate) {
      if (!cloud && !addressing?.recipient) return;
      const stage = await prepareUpload(api, state, uploadPath, candidate, signal);
      if (stage.remote) state.remoteTask = stage as MemoryPackageTransfer;
      else if (cloud) {
        // Storage can change between file selection and upload admission.
        view.status("");
        return;
      }
      state.transfer = current;
      const progress = view.uploadProgress(candidate.size);
      view.status("");
      context.controls();
      await uploadMemoryPackage(uploadPath, candidate, stage, signal, progress, t);
      if (stage.remote) {
        context.clearSelection();
        view.status(t("projects.memoryPackageQueuedHint"));
        await context.refreshQueue();
        return;
      }
    }
    if (!state.unlocked) return;
    view.status(t("projects.memoryPackageChecking"));
    result = await api<MemoryArchivePreview>(
      path + "memory-import-preview",
      "POST",
      { uploadId: state.uploadId, unlock: state.unlocked },
      signal,
    );
  } catch (error) {
    if (!current.signal.aborted) throw error;
    view.status(t("projects.memoryPackageUploadStopped"));
    if (state.remoteTask) await context.refreshQueue();
    return;
  } finally {
    state.transfer = undefined;
    view.finishUpload();
  }
  if (context.signal.aborted) return;
  state.preview = result;
  view.preview(result);
}

export function attachMemoryPackageImport({ dialog, signal, api, project, t, changed }: ImportSession) {
  const path = "/api/projects/" + encodeURIComponent(project) + "/";
  const uploadPath = path + "memory-upload";
  const state: ImportState = { remoteMode: false, busy: false };
  const view = attachMemoryImportView(dialog, t);
  const receipts = memoryPackageReceipts(dialog, signal, {
    api,
    project,
    path,
    t,
    run,
    changed,
    busy: () => state.busy,
    withdrawn: () => view.status(t("projects.memoryPackageWithdrawn")),
  });

  function controls() {
    view.controls({
      busy: state.busy,
      cloud: uploadsRemotely(state),
      fileSelected: Boolean(state.selected),
      addressed: state.addressing !== undefined,
      hasRecipient: Boolean(state.addressing?.recipient),
      remote: Boolean(state.remoteTask),
      transferring: Boolean(state.transfer),
      preview: state.preview,
    });
  }

  async function run(work: () => Promise<void>) {
    if (state.busy || signal.aborted) return;
    state.busy = true;
    controls();
    view.status(t("common.pageLoading"));
    try {
      await work();
    } catch (error) {
      if (!signal.aborted) view.status(error instanceof Error ? error.message : t("harness.errorUnavailable"));
    } finally {
      state.busy = false;
      if (!signal.aborted) controls();
    }
  }

  async function removeUpload(id: string, requestSignal: AbortSignal) {
    const response = await request(uploadPath + "?" + new URLSearchParams({ upload: id }), {
      method: "DELETE",
      signal: requestSignal,
    });
    if (!response.ok && response.status !== 404) throw new Error(t("harness.errorUnavailable"));
  }

  function resetUpload() {
    if (state.uploadId && !state.remoteTask)
      void removeUpload(state.uploadId, AbortSignal.timeout(10_000)).catch(() => {});
    state.uploadId = undefined;
    state.remoteTask = undefined;
  }

  function clearSelection() {
    resetUpload();
    state.selected = state.preview = state.addressing = state.unlocked = undefined;
    view.resetFile();
  }

  function selectFile(candidate: File | undefined) {
    if (!candidate) return;
    void run(async () => {
      const resuming = state.remoteTask?.state === "uploading" && !state.selected ? state.remoteTask : undefined;
      if (!resuming) clearSelection();
      view.status("");
      if (!candidate.name.toLowerCase().endsWith(memoryPackageExtension) || candidate.size < pmfMinimumBytes)
        throw new Error(t("projects.memoryPackageInvalid"));
      if (candidate.size > memoryPackageUploadMaxBytes) throw new Error(t("harness.errorContextTooLarge"));
      const envelope = await readMemoryPackageRecipient(candidate, t);
      if (signal.aborted) return;
      if (
        resuming &&
        (resuming.size !== candidate.size ||
          resuming.name !== candidate.name ||
          (resuming.envelope && resuming.envelope !== envelope.envelope))
      )
        throw new Error(t("projects.memoryPackageResumeMismatch"));
      state.selected = candidate;
      state.addressing = envelope;
      view.selectFile(candidate.name, candidate.size);
      if (!uploadsRemotely(state) && !envelope.recipient) view.status(t("projects.memoryPackageMissingKey"));
    });
  }

  const queue = memoryPackageQueue(
    view.queue,
    uploadPath,
    signal,
    t,
    (enabled) => {
      state.remoteMode = enabled;
      controls();
    },
    (task) => {
      if (state.busy) return;
      clearSelection();
      state.remoteTask = task;
      state.uploadId = task.id;
      view.selectFile(task.name, task.size);
      view.status("");
      if (task.state === "awaiting-key" && task.envelope) {
        state.addressing = readMemoryPackageEnvelope(decodeBase64Url(task.envelope), t);
        if (!state.addressing.recipient) view.status(t("projects.memoryPackageMissingKey"));
      } else {
        view.status(t("projects.memoryPackageResumeHint"));
      }
      controls();
      view.focusSelection();
    },
    async (task) => {
      if (state.busy) return;
      await removeUpload(task.id, signal);
      if (task.id === state.uploadId) clearSelection();
      controls();
    },
  );

  function submit() {
    if (!state.preview) return;
    const token = state.preview.token;
    void run(async () => {
      try {
        const result = await api<MemoryArchiveImport>(
          path + "memory-import",
          "POST",
          { uploadId: state.uploadId, token, unlock: state.unlocked },
          signal,
        );
        if (signal.aborted) return;
        const importedRemote = state.remoteTask?.id;
        clearSelection();
        if (importedRemote)
          void removeUpload(importedRemote, AbortSignal.timeout(10_000)).then(queue.refresh, queue.refresh);
        changed();
        view.status(memoryImportSummary(t, result));
        await receipts.reveal();
      } catch (error) {
        if (isRecord(error) && error.code === "conflict") {
          state.preview = undefined;
          view.clearPreview();
          throw new Error(t("projects.memoryPackageChanged"), { cause: error });
        }
        throw error;
      }
    });
  }

  const review = {
    api,
    t,
    path,
    uploadPath,
    signal,
    state,
    view,
    controls,
    clearSelection,
    refreshQueue: queue.refresh,
  };
  void queue.refresh();
  view.bind({
    selectFile,
    busy: () => state.busy,
    update: controls,
    pause: () => state.transfer?.abort(),
    review: () => void run(() => reviewMemoryPackage(review)),
    submit,
  });
  dialog.addEventListener(
    "close",
    () => {
      state.unlocked = undefined;
      view.clearPassword();
      resetUpload();
    },
    { once: true },
  );
}
