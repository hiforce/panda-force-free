import { recover, reportFailure } from "../../shared/operation-diagnostics.js";
import { organizationCandidates } from "./association.js";
import type { MemoryOrganizationBoundary } from "../conversation-history/memory.js";
import { randomUUID } from "node:crypto";
import type { HarnessAttachment, HarnessRun, HarnessMessage } from "../../shared/harness/contracts.js";
import type { MemoryImagePreview } from "../../shared/project-memory/contracts.js";
import type { RuntimeSelection } from "../../shared/engine/runtime-selection.js";
import { memoryLanguageLabel } from "../../shared/project-memory/language.js";
import type { MemoryOrganizationEntry } from "../../shared/project-memory/organization.js";
import type { ConversationHistory } from "../conversation-history/ports.js";
import type { RecordStore, RecordTransaction } from "../storage-records/contracts.js";
import { decode } from "./storage/values.js";
import type { RecordedMemoryTurn } from "./backfill.js";
import type { ModelReviewPort } from "./model-review.js";
import { summaryExcerpt, modelExcerpt, organizationEvidenceExcerpt, organizationSourceRanges } from "./model-review.js";
import { digest, entryId, namespace, type MemoryJob } from "./records.js";

import { recallContext } from "./priority.js";

interface MemoryOrganizationWork extends MemoryOrganizationBoundary {
  throughBytes: number;
  seq: number;
  attempts: number;
  lease?: string;
}

const pendingKind = "project-memory-organization";
const finishedKind = "memory-organization-cursor";
const failedKind = "memory-organization-failed";
const key = (id: string) => `memory-organization:${id}`;
export const memoryOrganizationLookbackMs = 30 * 86_400_000;
const leaseMs = 180_000;
const maxAttempts = 4;

export const sameOrganizationBoundary = (left: MemoryOrganizationBoundary, right: MemoryOrganizationBoundary) =>
  left.owner === right.owner &&
  left.projectId === right.projectId &&
  left.sourceRevision === right.sourceRevision &&
  left.policyRevision === right.policyRevision &&
  left.generation === right.generation;

type Reader = Pick<RecordTransaction, "get" | "list">;
type ScanScope = RuntimeSelection | null;
type ScanItem = { message: HarnessMessage; throughBytes: number };

export class MemoryOrganizations {
  constructor(
    private readonly metadata: RecordStore,
    private readonly now: () => number,
    private readonly scope: (work: MemoryOrganizationWork, reader: Reader) => Promise<ScanScope>,
    private readonly page: (
      work: MemoryOrganizationWork,
      selection: RuntimeSelection,
      signal: AbortSignal,
    ) => Promise<{ nextBytes: number; turns: RecordedMemoryTurn[] }>,
    private readonly record: (
      tx: RecordTransaction,
      work: MemoryOrganizationWork,
      turns: RecordedMemoryTurn[],
    ) => Promise<number>,
  ) {}

  async enqueue(tx: RecordTransaction, boundary: MemoryOrganizationBoundary, throughBytes: number, seq: number) {
    const id = key(boundary.conversationId),
      prior = await tx.get(id);
    const previous = decode<MemoryOrganizationWork>(prior);
    const same = previous && sameOrganizationBoundary(previous, boundary);
    if (same && previous.throughBytes >= throughBytes) return;
    const advance = same && prior?.kind === pendingKind;
    const work: MemoryOrganizationWork = {
      ...boundary,
      throughBytes,
      seq,
      attempts: advance ? previous.attempts : 0,
      ...(advance && previous.lease ? { lease: previous.lease } : {}),
      fromBytes: same ? previous.fromBytes : boundary.fromBytes,
    };
    await tx.put(
      {
        id,
        kind: pendingKind,
        owner: namespace(work.owner, work.projectId),
        revision: (prior?.revision ?? 0) + 1,
        data: JSON.stringify(work),
        updatedAt: work.lease ? prior!.updatedAt : this.now(),
      },
      prior?.revision ?? null,
    );
  }

  async status(
    tx: Reader,
    boundary: Pick<MemoryOrganizationBoundary, "conversationId"> & Partial<MemoryOrganizationBoundary>,
  ) {
    const row = await tx.get(key(boundary.conversationId));
    const work = decode<MemoryOrganizationWork>(row);
    if (
      !work ||
      work.generation !== boundary.generation ||
      work.sourceRevision !== boundary.sourceRevision ||
      work.policyRevision !== boundary.policyRevision
    )
      return { pending: 0, failed: 0 };
    return { pending: row?.kind === pendingKind ? 1 : 0, failed: row?.kind === failedKind ? 1 : 0 };
  }

  async retry(tx: RecordTransaction, id: string) {
    const prior = await tx.get(key(id));
    if (!prior || prior.kind !== failedKind) return 0;
    const work = decode<MemoryOrganizationWork>(prior)!;
    if (!(await this.scope(work, tx))) return 0;
    await tx.put(
      {
        ...prior,
        kind: pendingKind,
        data: JSON.stringify({ ...work, attempts: 0, lease: undefined }),
        updatedAt: this.now(),
        revision: prior.revision + 1,
      },
      prior.revision,
    );
    return 1;
  }

  async processNext(signal: AbortSignal) {
    const [due] = await this.metadata.list(pendingKind, undefined, {
      limit: 1,
      oldestFirst: true,
      updatedThrough: this.now(),
    });
    if (!due || signal.aborted) return;
    const reader = { get: (id: string) => this.metadata.read(id), list: this.metadata.list.bind(this.metadata) };
    const work = await this.metadata.transaction(async (tx) => {
      const current = await tx.get(due.id);
      if (!current || current.kind !== pendingKind || current.updatedAt > this.now()) return null;
      const next = { ...current, revision: current.revision + 1 };
      const pending = decode<MemoryOrganizationWork>(current)!;
      if (pending.attempts >= maxAttempts) {
        await tx.put({ ...next, kind: failedKind }, current.revision);
        return null;
      }
      const claimed = { ...pending, attempts: pending.attempts + 1, lease: randomUUID() };
      await tx.put({ ...next, updatedAt: this.now() + leaseMs, data: JSON.stringify(claimed) }, current.revision);
      return claimed;
    });
    if (!work) return;
    const finish = async (page?: { nextBytes: number; turns: RecordedMemoryTurn[] }, failed = false) =>
      this.metadata.transaction(async (tx) => {
        const row = await tx.get(due.id);
        const current = decode<MemoryOrganizationWork>(row);
        if (!row || !current || current.lease !== work.lease || row.updatedAt <= this.now()) return;
        const next = { ...current };
        delete next.lease;
        let kind = pendingKind;
        let delay = 0;
        if (signal.aborted) {
          next.attempts--;
        } else if (failed) {
          if (work.attempts >= maxAttempts) kind = failedKind;
          else delay = 1000 * 2 ** work.attempts;
        } else if (!page || !(await this.scope(work, tx))) {
          kind = finishedKind;
        } else {
          await this.record(tx, work, page.turns);
          // Advance the cursor in the same transaction as the evidence. Later completions extend the high watermark.
          next.fromBytes = page.nextBytes;
          next.attempts = 0;
          if (next.fromBytes >= next.throughBytes) kind = finishedKind;
        }
        await tx.put(
          {
            ...row,
            kind,
            revision: row.revision + 1,
            data: JSON.stringify(next),
            updatedAt: this.now() + delay,
          },
          row.revision,
        );
      });
    try {
      const selection = await this.scope(work, reader);
      await finish(selection ? await this.page(work, selection, signal) : undefined);
    } catch (error) {
      reportFailure("project-memory/organization-worker#183", error);
      await finish(undefined, true);
    }
  }
}

function canUpdateSummary(prior: MemoryOrganizationEntry | undefined, job: MemoryJob, value: string) {
  if (!prior) return true;
  return (
    prior.assistantOnly === true &&
    !!prior.version &&
    !!prior.value &&
    (prior.recordedAt ?? 0) < job.createdAt &&
    prior.value.replace(/^\[AI [\d-]+\] /u, "") !== value
  );
}
type AcceptedSource = { images: HarnessAttachment[]; run: HarnessRun; user: string; job: MemoryJob; offset: number };
function organizationSources(
  accepted: Map<string, AcceptedSource>,
  assistantText: Map<string, string>,
  input: { assistantSummaries?: boolean; graphOnly?: true },
) {
  const summaries = new Map<string, { job: MemoryJob; text: string }>();
  const seenReplies = new Set<string>();
  const sources = [...accepted.entries()].map(([id, { run, user, job }]) => {
    const text = run.status === "complete" ? (assistantText.get(run.assistantMessageId) ?? "") : "";
    const summaryId = run.assistantMessageId;
    if (input.assistantSummaries && !input.graphOnly && !accepted.has(summaryId) && !summaries.has(summaryId)) {
      const assistant = summaryExcerpt(text);
      if (assistant && !seenReplies.has(assistant)) {
        seenReplies.add(assistant);
        summaries.set(summaryId, { job: { ...job, messageId: summaryId }, text: assistant });
        return { id, user, assistant, summaryId };
      }
    }
    return { id, user, assistant: input.assistantSummaries ? undefined : (modelExcerpt(text) ?? undefined) };
  });
  return { sources, summaries };
}

async function finalReplies(
  accepted: Map<string, AcceptedSource>,
  input: {
    history: ConversationHistory;
    owner: string;
    conversationId: string;
    throughBytes: number;
    nextBytes: number;
  },
) {
  const replyParts = new Map<string, string>();
  const assistantText = new Map([...accepted.values()].map(({ run }) => [run.assistantMessageId, ""]));
  // Only final text from a completed, in-scope turn may become summary evidence.
  const visible = await input.history.window(input.owner, input.conversationId, input.throughBytes, {
    beforeBytes: input.nextBytes,
    maxBytes: 1024 * 1024 + 1,
  });
  for (const event of visible.events) {
    if (event.type !== "text" || event.activity || !assistantText.has(event.messageId)) continue;
    if (event.replyPart && event.replyPart !== replyParts.get(event.messageId)) {
      replyParts.set(event.messageId, event.replyPart);
      assistantText.set(event.messageId, "");
    }
    const previous = assistantText.get(event.messageId)!;
    if (previous.length < 65_537)
      assistantText.set(event.messageId, previous + event.text.slice(0, 65_537 - previous.length));
  }
  return assistantText;
}

async function approvedImages(
  found: readonly import("./organization-tools.js").OrganizationClaim[],
  accepted: Map<string, AcceptedSource>,
  input: {
    graphOnly?: true;
    signal?: AbortSignal;
    eligible?: () => Promise<boolean>;
    captureImage?: (attachment: HarnessAttachment) => Promise<MemoryImagePreview | undefined>;
  },
) {
  const visuals: RecordedMemoryTurn[] = [];
  for (const proposal of found) {
    if (!proposal.saveImage || input.graphOnly || !input.captureImage) continue;
    const source = accepted.get(proposal.sourceId);
    if (!source || (input.eligible && !(await input.eligible()))) continue;
    for (const image of source.images) {
      input.signal?.throwIfAborted();
      const preview = await input
        .captureImage(image)
        .catch(recover("project-memory/organization-worker#270", undefined));
      if (!preview) continue;
      const { title, value, annotations, sourceRange } = proposal;
      if (!sourceRange) continue;
      visuals.push({
        job: source.job,
        claims: [
          {
            key: "visual-memory-" + digest([preview.base64, value]).slice(0, 32),
            scope: "project",
            value,
            title,
            annotations,
            replaces: false,
            preview,
            sourceQuote: source.user.slice(sourceRange.start, sourceRange.end),
          },
        ],
      });
    }
  }
  return visuals;
}

export async function organizeHistoryPage(input: {
  owner: string;
  projectId: string;
  conversationId: string;
  throughBytes: number;
  policyRevision: number;
  generation: number;
  nextBytes: number;
  items: ScanItem[];
  selection: RuntimeSelection;
  assistantSummaries?: boolean;
  projectionOnly?: true;
  graphOnly?: true;
  history: ConversationHistory;
  reader: Reader;
  models?: ModelReviewPort;
  entries: () => Promise<MemoryOrganizationEntry[]>;
  preferences: () => Promise<{ language: string; revision: string }>;
  signal?: AbortSignal;
  eligible?: () => Promise<boolean>;
  captureImage?: (attachment: HarnessAttachment) => Promise<MemoryImagePreview | undefined>;
}): Promise<RecordedMemoryTurn[]> {
  const accepted = new Map<string, AcceptedSource>();

  for (const item of input.items) {
    const { message } = item;
    if (message.runtimeId === "import" || !message.runId) continue;
    const excerpts = organizationSourceRanges(message.text);
    if (!excerpts.length) {
      if (!input.assistantSummaries || input.graphOnly) continue;
      excerpts.push({ user: "", offset: 0 });
    }
    const run = decode<HarnessRun>(await input.reader.get(`run:${message.runId}`));
    if (
      !run ||
      !["complete", "error", "cancelled", "uncertain"].includes(run.status) ||
      run.owner !== input.owner ||
      run.conversationId !== input.conversationId ||
      (run.userMessageId !== message.id && !message.steered)
    )
      continue;
    const job: MemoryJob = {
      owner: input.owner,
      projectId: input.projectId,
      conversationId: input.conversationId,
      messageId: message.id,
      seq: message.seq,
      throughBytes: item.throughBytes,
      policyRevision: input.policyRevision,
      generation: input.generation,
      createdAt: message.createdAt,
      attempts: 0,
    };
    for (const [index, { user, offset }] of excerpts.entries()) {
      if (!input.graphOnly && run.status !== "complete") continue;
      const sourceId = index === 0 ? message.id : `${message.id}:${index}`;
      accepted.set(sourceId, {
        run,
        user,
        job,
        offset,
        images: message.attachments.filter((item) => item.kind === "image").slice(0, 2),
      });
    }
  }
  if (!accepted.size || input.projectionOnly) return [];
  if (!input.models?.organize) throw new Error("Memory organization is unavailable.");

  const assistantText = await finalReplies(accepted, input);
  const [entries, preferences] = await Promise.all([input.entries(), input.preferences()]);

  const { sources: rawSources, summaries } = organizationSources(accepted, assistantText, input);
  const sources = await Promise.all(
    rawSources
      .filter((source) => source.user || source.summaryId)
      .map(async (source) => {
        const { images, job } = accepted.get(source.id)!;
        const recalled = await recallContext(input.reader, job, entries);
        return {
          ...source,
          ...(images.length && input.captureImage ? { hasImage: true as const } : {}),
          ...(recalled.length ? { recentlyRecalledKeys: recalled } : {}),
        };
      }),
  );
  if (!sources.length) return [];
  // Keep the most relevant existing identities in view when the catalog grows.
  const corpus = sources.map((s) => [s.user, s.assistant].join(" ")).join("\n");
  const existing = organizationCandidates(entries, corpus).map((entry) => ({
    ...entry,
    value: entry.value && organizationEvidenceExcerpt(entry.value),
  }));
  input.signal?.throwIfAborted();
  if (input.eligible && !(await input.eligible())) return [];
  const found = await input.models.organize(
    input.owner,
    input.selection,
    {
      sources,
      existing,
      language: { tag: preferences.language, name: memoryLanguageLabel(preferences.language) },
      ...(input.graphOnly ? { mode: "graph" } : {}),
    },
    input.signal ?? AbortSignal.timeout(160_000),
  );
  const visuals = await approvedImages(found, accepted, input);
  const priorEntries = new Map(entries.map((entry) => [entryId(entry.key, entry.scope), entry]));
  return [
    ...visuals,
    ...found.flatMap(
      ({ sourceId, expectedVersion, expectedRelations, sourceRange, saveImage, ...claim }): RecordedMemoryTurn[] => {
        if (saveImage) return [];
        const id = entryId(claim.key, claim.scope);
        const prior = priorEntries.get(id);
        if (
          input.graphOnly &&
          (!claim.graph ||
            claim.replaces ||
            (prior && prior.value !== claim.value && !(prior.event && claim.graph.event)))
        )
          return [];
        const summary = summaries.get(sourceId);
        if (summary) {
          const content = claim.value.replace(/^(?:\[AI \d{4}-\d{2}-\d{2}\]\s*)+/u, "");
          if (
            !content ||
            !sourceRange ||
            claim.sourceRole !== "assistant" ||
            claim.replaces ||
            !canUpdateSummary(prior, summary.job, content)
          )
            return [];
          const quote = summary.text.slice(sourceRange.start, sourceRange.end);
          if (!quote || assistantText.get(sourceId)?.slice(sourceRange.start, sourceRange.end) !== quote) return [];
          const date = new Date(summary.job.createdAt).toISOString().slice(0, 10);
          return [
            {
              job: summary.job,
              claims: [
                {
                  ...claim,
                  replaces: !!prior,
                  value: "[AI " + date + "] " + content,
                  sourceRange,
                  sourceQuote: quote,
                },
              ],
              expected: { id, version: prior?.version ?? null },
              languageRevision: preferences.revision,
            },
          ];
        }
        if (!accepted.has(sourceId) || claim.sourceRole) return [];
        const { job, offset, user } = accepted.get(sourceId)!;
        if (
          claim.reinforces &&
          (input.graphOnly || !prior || prior.version !== claim.reinforces || (prior.recordedAt ?? 0) > job.createdAt)
        )
          return [];
        return [
          {
            job,
            claims: [
              {
                ...claim,
                ...(input.graphOnly && prior?.value === claim.value
                  ? {
                      title: undefined,
                      annotations: undefined,
                      relations: undefined,
                    }
                  : {}),
                ...(sourceRange
                  ? {
                      sourceRange: { start: offset + sourceRange.start, end: offset + sourceRange.end },
                      sourceQuote: user.slice(sourceRange.start, sourceRange.end),
                    }
                  : {}),
              },
            ],
            expected: { id, version: expectedVersion },
            expectedRelations: input.graphOnly && prior?.value === claim.value ? undefined : expectedRelations,
            languageRevision: preferences.revision,
          },
        ];
      },
    ),
  ];
}

export type { MemoryOrganizationBoundary } from "../conversation-history/memory.js";
