import { storage, STORAGE_KEYS } from "../core/storage.js";
import { createInputHistory } from "./input-history.js";

import type { ComposerAttachment } from "../../shared/data-contracts.js";
import { isRecord } from "../../shared/records.js";
import type { ComposerDraft, DraftRepository } from "../contracts/repositories.js";

interface ComposerDraftPorts {
  getActiveThreadId(): string | null | undefined;
  getDraftSnapshot(): ComposerDraft;
  getNewDraftKey?(): string;
  getLegacyNewDraftKey?(): string | null;
  migrateLegacyGlobalDraft?(): boolean;
}

function decodeDraft(value: unknown): ComposerDraft | undefined {
  if (!isRecord(value) || typeof value.text !== "string") return;
  const mentions = Array.isArray(value.mentions)
    ? value.mentions.flatMap((m: unknown) =>
        isRecord(m) && typeof m.id === "string" && typeof m.title === "string"
          ? [{ ...m, id: m.id, title: m.title }]
          : [],
      )
    : [];
  const attachments = Array.isArray(value.attachments)
    ? value.attachments.flatMap((a: unknown, i: number) =>
        isRecord(a) && typeof a.name === "string" && typeof a.status === "string"
          ? [
              {
                ...a,
                name: a.name,
                status: a.status,
                id: typeof a.id === "string" ? a.id : "legacy-" + i,
                kind: typeof a.kind === "string" ? a.kind : "file",
              },
            ]
          : [],
      )
    : [];
  const skills = Array.isArray(value.skills)
    ? value.skills.filter(
        (s: unknown): s is NonNullable<ComposerDraft["skills"]>[number] =>
          isRecord(s) &&
          typeof s.id === "string" &&
          typeof s.packageId === "string" &&
          typeof s.version === "string" &&
          typeof s.digest === "string" &&
          isRecord(s.parameters) &&
          Object.values(s.parameters).every((v) => ["boolean", "string", "number"].includes(typeof v)),
      )
    : undefined;
  return {
    ...value,
    text: value.text,
    mentions,
    attachments,
    skills,
    creationSkillsVersion: value.creationSkillsVersion === 1 ? 1 : undefined,
  };
}
function readStoredDrafts() {
  const drafts = new Map<string, ComposerDraft>();
  try {
    const value: unknown = JSON.parse(storage.get(STORAGE_KEYS.composerDrafts) || "{}");
    if (isRecord(value))
      for (const [key, draft] of Object.entries(value)) {
        // Keep legacy draft fields and attachment metadata for the active composer.
        const decoded = decodeDraft(draft);
        if (decoded) drafts.set(key, decoded);
      }
  } catch {
    // Invalid browser storage must not block opening the composer.
  }
  return drafts;
}

/** Owns per-session drafts and exposes the composer input history. */
export function createComposerDrafts({
  getActiveThreadId,
  getDraftSnapshot,
  getNewDraftKey = () => "__new__",
  getLegacyNewDraftKey = () => null,
  migrateLegacyGlobalDraft = () => true,
}: ComposerDraftPorts): DraftRepository {
  const composerDrafts = readStoredDrafts();
  function persistComposerDrafts() {
    try {
      storage.set(
        STORAGE_KEYS.composerDrafts,
        JSON.stringify(
          Object.fromEntries(
            [...composerDrafts].map(([key, draft]) => [
              key,
              {
                ...draft,
                attachments: (draft.attachments || []).filter((attachment) => attachment.status === "ready"),
              },
            ]),
          ),
        ),
      );
    } catch {}
  }
  function composerDraftKey(threadId = getActiveThreadId()) {
    return threadId || getNewDraftKey();
  }
  function persistComposerDraft() {
    const key = composerDraftKey(),
      draft = getDraftSnapshot();
    if (!draft.text.trim() && !draft.mentions.length && !draft.attachments.length && !draft.skills)
      composerDrafts.delete(key);
    else composerDrafts.set(key, draft);
    persistComposerDrafts();
  }
  function clearComposerDraft(threadId?: string) {
    composerDrafts.delete(composerDraftKey(threadId));
    persistComposerDrafts();
  }
  function migrateDraft(from: string, to: string) {
    if (from === to || composerDrafts.has(to)) return;
    const draft = composerDrafts.get(from);
    if (!draft) return;
    composerDrafts.set(to, draft);
    composerDrafts.delete(from);
    persistComposerDrafts();
  }

  function getComposerDraft(threadId?: string) {
    const key = composerDraftKey(threadId);
    if (!threadId) {
      const legacy = getLegacyNewDraftKey();
      if (legacy) migrateDraft(legacy, key);
      // The unscoped draft belongs to the first chosen project that still needs it.
      if (migrateLegacyGlobalDraft()) migrateDraft("__new__", key);
    }
    return composerDrafts.get(key);
  }
  function setComposerDraft(threadId: string, draft: ComposerDraft) {
    composerDrafts.set(composerDraftKey(threadId), draft);
    persistComposerDrafts();
  }

  function updateAttachment(id: string, patch: Partial<ComposerAttachment>) {
    for (const [key, draft] of composerDrafts) {
      if (!draft.attachments?.some((attachment) => attachment.id === id)) continue;
      composerDrafts.set(key, {
        ...draft,
        attachments: draft.attachments.map((attachment) =>
          attachment.id === id ? { ...attachment, ...patch, id } : attachment,
        ),
      });
    }
    persistComposerDrafts();
  }

  const { composerHistory, loadComposerHistory } = createInputHistory();

  return {
    composerHistory,
    loadComposerHistory,
    persistComposerDraft,
    clearComposerDraft,
    getComposerDraft,
    setComposerDraft,
    updateAttachment,
  };
}
