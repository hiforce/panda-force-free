import type { EditorialApplicationIntent, EditorialReceipt } from "../../shared/editorial/contracts.js";
import { stableJson } from "../../shared/stable-json.js";
import { isMetadataPending } from "../../shared/async-value.js";
import type { StorageMode } from "../../shared/storage/session.js";
import type { EditorialSource, StoredEditorialProposal } from "./ports.js";
import type {
  EditorialSourceCompletion,
  EditorialSourceGuard,
  EditorialWorkflowSources,
  EditorialWorkflowStore,
} from "./workflow-ports.js";
import { EditorialError } from "./errors.js";
import { editorialValue } from "./input.js";
import { editorialBody } from "./patch.js";

/** User confirmation is durable before native source work. Reconciliation only observes an existing native receipt. */
export class EditorialApplications<M extends StorageMode> {
  constructor(
    private store: EditorialWorkflowStore<M>,
    private sources: EditorialWorkflowSources<M>,
  ) {}

  private body(stored: StoredEditorialProposal, intent: EditorialApplicationIntent, source: EditorialSource) {
    if (stableJson(source.ref) !== stableJson(intent.source)) throw new EditorialError("staleSource", 409);
    return editorialBody(
      source.body,
      intent.selected.map((id) => {
        const edit = stored.proposal.edits.find((edit) => edit.id === id);
        if (!edit) throw new EditorialError("invalidInput");
        return edit;
      }),
    );
  }
  private completion(
    intent: EditorialApplicationIntent,
    assertCurrent: EditorialSourceGuard,
  ): EditorialSourceCompletion<M> {
    const { records, metadata } = this.store;
    const selection = JSON.stringify(intent.selected);
    const receipt = () =>
      metadata.run(() =>
        metadata.step(assertCurrent(), () =>
          metadata.step(records.get(intent.reviewer, intent.proposalId), (stored) => {
            if (stored.digest !== intent.digest) throw new EditorialError("staleProposal", 409);
            if (stored.receipt && stored.selection !== selection) throw new EditorialError("alreadyApplied", 409);
            return stored.receipt;
          }),
        ),
      );
    return {
      receipt,
      record: (applied) =>
        this.store.proposal(intent.proposalId).transaction(() =>
          metadata.step(receipt(), (previous) => {
            if (previous) return previous;
            if (
              applied.ref.documentId !== intent.source.documentId ||
              applied.ref.projectId !== intent.source.projectId ||
              applied.ref.version < intent.source.version ||
              (applied.commit !== undefined && !/^[a-f0-9]{40}$/.test(applied.commit))
            )
              throw new EditorialError("unavailable", 503);
            const result: EditorialReceipt = {
              ...intent,
              applied: applied.ref,
              ...(applied.commit ? { commit: applied.commit } : {}),
            };
            return metadata.step(records.apply(result, selection), () => result);
          }),
        ),
    };
  }
  async recover(owner: string, stored: StoredEditorialProposal, assertCurrent: EditorialSourceGuard) {
    if (stored.receipt) return stored;
    const { records, metadata } = this.store;
    const intent = await records.intent(owner, stored.proposal.id);
    if (!intent) return stored;
    const source = await this.sources.revision(
        intent.source.documentId,
        intent.source.revisionId,
        intent.source.projectId,
      ),
      applied = await this.sources.applied(intent, this.body(stored, intent, source));
    return metadata.step(assertCurrent(), () =>
      metadata.step(applied ? this.completion(intent, assertCurrent).record(applied) : undefined, () =>
        records.get(owner, stored.proposal.id),
      ),
    );
  }
  async accept(owner: string, input: Record<string, unknown>) {
    const { records, metadata } = this.store;
    owner = editorialValue(owner, 200);
    if (
      Object.keys(input).some((key) => !["id", "digest", "selected"].includes(key)) ||
      !Array.isArray(input.selected) ||
      !input.selected.length ||
      input.selected.length > 500 ||
      input.selected.some((id) => typeof id !== "string") ||
      new Set(input.selected).size !== input.selected.length
    )
      throw new EditorialError("invalidInput");
    const id = editorialValue(input.id),
      expected = editorialValue(input.digest),
      selected = (input.selected as string[]).toSorted(),
      stored = await records.get(owner, id),
      sourceRef = stored.proposal.source;
    if (stored.digest !== expected) throw new EditorialError("staleProposal", 409);
    const assertCurrent = await this.sources.authorize(sourceRef.documentId, sourceRef.projectId);
    const confirmed = metadata.step(assertCurrent(), () => undefined);
    if (isMetadataPending(confirmed)) await confirmed;
    if (stored.receipt) {
      if (stored.selection !== JSON.stringify(selected)) throw new EditorialError("alreadyApplied", 409);
      return stored.receipt;
    }
    let intent = await records.intent(owner, id);
    if (intent && JSON.stringify(intent.selected) !== JSON.stringify(selected))
      throw new EditorialError("alreadyApplied", 409);
    const source = await this.sources.revision(sourceRef.documentId, sourceRef.revisionId, sourceRef.projectId);
    const proposed: EditorialApplicationIntent = intent ?? {
      proposalId: id,
      digest: expected,
      source: sourceRef,
      selected,
      reviewer: owner,
      appliedAt: Date.now(),
    };
    const body = this.body(stored, proposed, source);
    if (!intent) {
      if (stableJson(await this.sources.current(sourceRef.documentId, sourceRef.projectId)) !== stableJson(sourceRef))
        throw new EditorialError("staleSource", 409);
      const reserved = this.store
        .proposal(id)
        .transaction(() => metadata.step(assertCurrent(), () => records.reserve(proposed)));
      intent = isMetadataPending(reserved) ? await reserved : reserved;
    }
    const accepted = intent;
    return metadata.step(assertCurrent(), () =>
      this.sources.apply(accepted, body, this.completion(accepted, assertCurrent)),
    );
  }
}
