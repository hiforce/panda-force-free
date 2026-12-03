import { setTimeout as delay } from "node:timers/promises";
import { CliError, cliId, cliObject, cliText } from "../../../shared/cli/contracts.js";
import { validSessionReference } from "../../../shared/engine/session-reference.js";
import type { SessionSummary } from "../../../shared/engine/types.js";
import type { HarnessConversation, HarnessMessage } from "../../../shared/harness/contracts.js";
import { harnessConversationId, harnessId } from "../../../shared/engine/session-reference.js";
import { visibleHarnessText } from "../../../shared/harness/text.js";
import type { HarnessConversations } from "../../harness/conversations.js";
import type { HarnessPrincipal } from "../../harness/registry.js";
import type { HarnessSourcePage } from "../../harness/ports.js";
import type { CliApplicationHandler, CliContentCommands } from "../commands.js";

function managedSummary(
  session: Pick<HarnessConversation, "id" | "title" | "runtimeId" | "activeRunId" | "updatedAt" | "revision">,
) {
  const { id, title, runtimeId, activeRunId, updatedAt, revision } = session;
  return { id: harnessConversationId(id), title, runtimeId, activeRunId, updatedAt, revision, managed: true };
}
function nativeSummary(session: SessionSummary) {
  const { id, name, status, updatedAt } = session;
  return { id, title: visibleHarnessText(name || ""), runtimeId: "codex", status, updatedAt, managed: false };
}

function visibleMessage({ id, seq, runId, role, text, status, createdAt, activity }: HarnessMessage) {
  return {
    id,
    seq,
    runId,
    role,
    text: visibleHarnessText(text),
    status,
    createdAt,
    ...(activity ? { activity: { kind: activity.kind } } : {}),
  };
}
function turnPayload(value: unknown, steering: boolean) {
  const payload = cliObject(value, steering ? ["text", "attachmentIds"] : ["text", "attachmentIds", "model", "effort"]);
  const text = payload.text ?? "";
  const attachmentIds = payload.attachmentIds ?? [];
  if (typeof text !== "string" || !Array.isArray(attachmentIds) || attachmentIds.some((id) => typeof id !== "string"))
    throw new CliError("invalidInput");
  return { text, attachmentIds, model: selection(payload.model), effort: selection(payload.effort) };
}
function selection(value: unknown) {
  if (value === undefined || value === null || typeof value === "string") return value;
  throw new CliError("invalidInput");
}

export function cliSessionCommands(options: {
  authorize(owner: string, project: string, write?: boolean): Promise<void>;
  principal(owner: string): Promise<HarnessPrincipal>;
  managed: Pick<HarnessConversations, "list" | "snapshot" | "create" | "submit" | "steer" | "cancel" | "switch">;
  memberships(): Promise<ReadonlyMap<string, string>>;
  membership(id: string): Promise<string | undefined>;
  nativeList(cursor?: string): Promise<{ sessions: SessionSummary[]; nextCursor: string | null }>;
  nativeRead(id: string): Promise<SessionSummary>;
  nativeHistory(id: string, cwd: string, cursor?: string): Promise<HarnessSourcePage>;
}): NonNullable<CliContentCommands["application"]> {
  const scoped =
    (
      run: (
        principal: HarnessPrincipal,
        project: string,
        args: Record<string, unknown>,
        signal: AbortSignal,
      ) => Promise<unknown>,
      write = false,
    ): CliApplicationHandler =>
    async ({ owner }, args, signal) => {
      const project = cliId(args.project);
      await options.authorize(owner, project, write);
      signal.throwIfAborted();
      return run(await options.principal(owner), project, args, signal);
    };
  const ensureProject = async (id: string, project: string, storedProject?: string | null) => {
    if (((await options.membership(id)) ?? storedProject ?? "personal") !== project)
      throw new CliError("notFound", 404);
  };
  const detail = (messages: boolean) =>
    scoped(async (principal, project, args, signal) => {
      const reference = args.id;
      if (!validSessionReference(reference)) throw new CliError("invalidInput");
      const cursor = args.cursor === undefined ? undefined : cliText(args.cursor, 8192);
      const id = harnessId(reference);
      if (!id) {
        if (!principal.administrator) throw new CliError("notFound", 404);
        await ensureProject(reference, project);
        const session = await options.nativeRead(reference);
        if (!messages) return { session: { ...nativeSummary(session), project } };
        const page = await options.nativeHistory(reference, session.cwd || "", cursor);
        await ensureProject(reference, project);
        await options.authorize(principal.owner, project);
        signal.throwIfAborted();
        return { messages: page.history, nextCursor: page.cursor };
      }
      const known = (await options.managed.list(principal)).find((item) => item.id === id);
      if (!known) throw new CliError("notFound", 404);
      await ensureProject(reference, project, known.projectId);
      if (!messages) return { session: { ...managedSummary(known), project } };
      let page: Parameters<HarnessConversations["snapshot"]>[2];
      if (cursor?.startsWith("source:")) {
        let value;
        try {
          value = JSON.parse(Buffer.from(cursor.slice(7), "base64url").toString("utf8"));
        } catch {
          throw new CliError("invalidInput");
        }
        if (typeof value?.cursor !== "string" || !Number.isSafeInteger(value.beforeSeq) || value.beforeSeq > 1)
          throw new CliError("invalidInput");
        page = { sourceCursor: value.cursor, beforeSeq: value.beforeSeq };
      } else if (cursor !== undefined) {
        const beforeBytes = Number(cursor);
        if (!/^\d+$/.test(cursor) || !Number.isSafeInteger(beforeBytes)) throw new CliError("invalidInput");
        page = { beforeBytes };
      }
      const result = await options.managed.snapshot(principal, id, page);
      await ensureProject(reference, project, result.conversation.projectId);
      await options.authorize(principal.owner, project);
      signal.throwIfAborted();
      return {
        messages: result.messages.map(visibleMessage),
        nextCursor: result.history.nextCursor ?? null,
      };
    });
  const requireManaged = async (principal: HarnessPrincipal, project: string, value: unknown) => {
    const id = harnessId(value);
    if (!id) throw new CliError("invalidInput");
    const item = (await options.managed.list(principal)).find((row) => row.id === id);
    if (!item) throw new CliError("notFound", 404);
    await ensureProject(harnessConversationId(id), project, item.projectId);
    return item;
  };
  return {
    "sessions.create": scoped(async (principal, project, args) => {
      const { title, memoryPrivate } =
        args.payload === undefined ? {} : cliObject(args.payload, ["title", "memoryPrivate"]);
      if (
        (title !== undefined && typeof title !== "string") ||
        (memoryPrivate !== undefined && typeof memoryPrivate !== "boolean")
      )
        throw new CliError("invalidInput");
      const requestId = cliId(args.requestId);
      const result = await options.managed.create(principal, {
        requestId,
        runtimeId: cliId(args.runtime),
        projectId: project === "personal" ? null : project,
        title,
        memoryPrivate,
      });
      return { session: { ...managedSummary(result.conversation), project } };
    }, true),
    "sessions.send": scoped(async (principal, project, args, signal) => {
      const session = await requireManaged(principal, project, args.id);
      const payload = turnPayload(args.payload, false);
      signal.throwIfAborted();
      const { runId, replay } = await options.managed.submit(principal, session.id, {
        ...payload,
        requestId: cliId(args.requestId),
      });
      return { sessionId: harnessConversationId(session.id), turnId: runId, replay, accepted: true };
    }, true),
    "sessions.steer": scoped(async (principal, project, args, signal) => {
      const session = await requireManaged(principal, project, args.id);
      const { text, attachmentIds } = turnPayload(args.payload, true);
      signal.throwIfAborted();
      return {
        receipt: await options.managed.steer(principal, session.id, {
          requestId: cliId(args.requestId),
          expectedTurnId: cliId(args.turn),
          text,
          attachmentIds,
        }),
      };
    }, true),
    "sessions.cancel": scoped(async (principal, project, args, signal) => {
      const session = await requireManaged(principal, project, args.id);
      const turnId = cliId(args.turn);
      signal.throwIfAborted();
      await options.managed.cancel(principal, session.id, turnId);
      return { sessionId: harnessConversationId(session.id), turnId, cancelled: true };
    }, true),
    "sessions.switch": scoped(async (principal, project, args, signal) => {
      const session = await requireManaged(principal, project, args.id);
      if (typeof args.revision !== "number" || !Number.isSafeInteger(args.revision) || args.revision < 0)
        throw new CliError("invalidInput");
      signal.throwIfAborted();
      const result = await options.managed.switch(principal, session.id, cliId(args.runtime), args.revision);
      return { session: { ...managedSummary(result.conversation), project } };
    }, true),
    "sessions.watch": scoped(async (principal, project, args, signal) => {
      const session = await requireManaged(principal, project, args.id);
      const after = args.after ?? -1,
        seconds = args.seconds ?? 15;
      if (
        typeof after !== "number" ||
        !Number.isSafeInteger(after) ||
        after < -1 ||
        typeof seconds !== "number" ||
        !Number.isSafeInteger(seconds) ||
        seconds < 1 ||
        seconds > 25
      )
        throw new CliError("invalidInput");
      const deadline = performance.now() + seconds * 1000;
      while (true) {
        signal.throwIfAborted();
        const result = await options.managed.snapshot(principal, session.id);
        await ensureProject(harnessConversationId(session.id), project, result.conversation.projectId);
        await options.authorize(principal.owner, project);
        if (Number(result.cursor) !== after)
          return {
            sessionId: harnessConversationId(session.id),
            after: Number(result.cursor),
            run: result.run,
            canSteer: result.canSteer ?? false,
            messages: result.messages.map(visibleMessage),
            waitTimedOut: false,
          };
        const remaining = deadline - performance.now();
        if (remaining <= 0)
          return {
            sessionId: harnessConversationId(session.id),
            after,
            run: result.run,
            canSteer: result.canSteer ?? false,
            messages: [],
            waitTimedOut: true,
          };
        await delay(Math.min(500, remaining), undefined, { signal });
      }
    }),
    "sessions.list": scoped(async (principal, project, args) => {
      const cursor = args.cursor === undefined ? undefined : cliText(args.cursor, 8192);
      const [assigned, managed, native] = await Promise.all([
        options.memberships(),
        cursor === undefined ? options.managed.list(principal) : Promise.resolve([]),
        principal.administrator ? options.nativeList(cursor) : Promise.resolve({ sessions: [], nextCursor: null }),
      ]);
      const sessions = [
        ...managed
          .filter((row) => (assigned.get(harnessConversationId(row.id)) ?? row.projectId ?? "personal") === project)
          .map(managedSummary),
        ...native.sessions.filter((row) => (assigned.get(row.id) ?? "personal") === project).map(nativeSummary),
      ].sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0));
      return { sessions, nextCursor: native.nextCursor };
    }),
    "sessions.read": detail(false),
    "sessions.messages": detail(true),
  };
}
