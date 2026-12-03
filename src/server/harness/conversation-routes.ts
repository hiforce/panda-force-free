import { HarnessError, type HarnessPermissionMode } from "../../shared/harness/contracts.js";
import { isRecord } from "../../shared/records.js";
import { readJsonBody } from "../http/body.js";
import type { RouteContext } from "../http/router.js";
import type { HarnessConversations } from "./conversations.js";
import type { HarnessPrincipal } from "./registry.js";

export type HarnessMemoryAction = (
  context: RouteContext,
  principal: HarnessPrincipal,
  id: string,
  action: string,
  input: Record<string, unknown>,
) => Promise<unknown>;

function createConversation(
  conversations: HarnessConversations,
  principal: HarnessPrincipal,
  input: Record<string, unknown>,
) {
  if (
    (input.cwd !== undefined && typeof input.cwd !== "string") ||
    (input.projectId !== undefined && input.projectId !== null && typeof input.projectId !== "string") ||
    (input.runtimeId !== undefined && typeof input.runtimeId !== "string") ||
    (input.memoryPrivate !== undefined && typeof input.memoryPrivate !== "boolean")
  )
    throw new HarnessError("invalidInput");
  return conversations.create(principal, {
    runtimeId: input.runtimeId as string | undefined,
    permissionMode: input.permissionMode as HarnessPermissionMode | undefined,
    projectId: input.projectId as string | undefined,
    cwd: input.cwd as string | undefined,
    memoryPrivate: input.memoryPrivate === true,
  });
}

function conversationHistory(
  conversations: HarnessConversations,
  principal: HarnessPrincipal,
  id: string,
  query: URLSearchParams,
) {
  const from = query.get("from");
  const to = query.get("to");
  const timezone = /(?:Z|[+-]\d{2}:\d{2})$/;
  if (!from || !to || !timezone.test(from) || !timezone.test(to)) throw new HarnessError("invalidInput");
  let cursor: { indexOffset: number; afterSeq?: number } | undefined;
  try {
    const value = query.get("cursor");
    if (value) cursor = JSON.parse(value) as typeof cursor;
  } catch {
    throw new HarnessError("invalidInput");
  }
  return conversations.history(principal, id, {
    from: Date.parse(from),
    to: Date.parse(to),
    query: query.get("query") ?? undefined,
    cursor,
    limit: 30,
  });
}

function snapshotOptions(cursor: string | null) {
  if (!cursor?.startsWith("source:")) return cursor ? { beforeBytes: Number(cursor) } : {};
  if (cursor.length > 32768) throw new HarnessError("invalidInput");
  let source: unknown;
  try {
    source = JSON.parse(Buffer.from(cursor.slice(7), "base64url").toString());
  } catch {
    throw new HarnessError("invalidInput");
  }
  if (
    !isRecord(source) ||
    typeof source.cursor !== "string" ||
    !source.cursor ||
    !Number.isSafeInteger(source.beforeSeq)
  )
    throw new HarnessError("invalidInput");
  return { beforeBytes: 0, sourceCursor: source.cursor, beforeSeq: Number(source.beforeSeq) };
}

async function updateConversation(
  conversations: HarnessConversations,
  principal: HarnessPrincipal,
  id: string,
  input: Record<string, unknown>,
) {
  if (input.permissionMode !== undefined && Number.isSafeInteger(input.revision))
    return conversations.configurePermission(principal, id, input.permissionMode, Number(input.revision));
  if (typeof input.runtimeId === "string" && Number.isSafeInteger(input.revision))
    return conversations.switch(principal, id, input.runtimeId, Number(input.revision));
  if (typeof input.title === "string") {
    await conversations.rename(principal, id, input.title);
    return conversations.snapshot(principal, id);
  }
  throw new HarnessError("invalidInput");
}

function submitConversationRun(
  conversations: HarnessConversations,
  principal: HarnessPrincipal,
  id: string,
  input: Record<string, unknown>,
) {
  if (
    typeof input.requestId !== "string" ||
    typeof input.text !== "string" ||
    (input.attachmentIds !== undefined && !Array.isArray(input.attachmentIds)) ||
    (input.model !== undefined && input.model !== null && typeof input.model !== "string") ||
    (input.effort !== undefined && input.effort !== null && typeof input.effort !== "string")
  )
    throw new HarnessError("invalidInput");
  return conversations.submit(principal, id, {
    requestId: input.requestId,
    clientId: input.clientId as string | undefined,
    text: input.text,
    attachmentIds: input.attachmentIds as string[] | undefined,
    model: input.model as string | null | undefined,
    effort: input.effort as string | null | undefined,
  });
}

function steerConversationRun(
  conversations: HarnessConversations,
  principal: HarnessPrincipal,
  id: string,
  input: Record<string, unknown>,
) {
  if (
    typeof input.requestId !== "string" ||
    typeof input.expectedTurnId !== "string" ||
    typeof input.text !== "string" ||
    (input.clientId !== undefined && typeof input.clientId !== "string") ||
    (input.attachmentIds !== undefined && !Array.isArray(input.attachmentIds))
  )
    throw new HarnessError("invalidInput");
  return conversations.steer(principal, id, {
    requestId: input.requestId,
    expectedTurnId: input.expectedTurnId,
    clientId: input.clientId,
    text: input.text,
    attachmentIds: input.attachmentIds,
  });
}

async function runAction(
  conversations: HarnessConversations,
  principal: HarnessPrincipal,
  id: string,
  segments: string[],
  input: Record<string, unknown>,
) {
  const action = segments[1];
  if (action === "runs") return submitConversationRun(conversations, principal, id, input);
  if (action === "steer" && segments.length === 2) return steerConversationRun(conversations, principal, id, input);
  if (action === "cancel") {
    if (input.expectedTurnId !== undefined && typeof input.expectedTurnId !== "string")
      throw new HarnessError("invalidInput");
    await conversations.cancel(principal, id, input.expectedTurnId);
    return {};
  }
  if (action === "recover") {
    await conversations.resolveUncertain(principal, id);
    return {};
  }
  if (
    action === "permissions" &&
    typeof input.id === "string" &&
    (input.optionId === null || typeof input.optionId === "string")
  ) {
    await conversations.permission(principal, id, input.id, input.optionId);
    return {};
  }
  throw new HarnessError("notFound", 404);
}

export function harnessConversationRequest(
  root: string,
  conversations: HarnessConversations,
  memoryAction?: HarnessMemoryAction,
) {
  return async (context: RouteContext, principal: HarnessPrincipal) => {
    const { req, url } = context;
    const { method } = req;
    const segments = url.pathname.slice(root.length).split("/").filter(Boolean);
    const [id, action] = segments;
    if (method === "DELETE") {
      if (!id || segments.length !== 1) throw new HarnessError("notFound", 404);
      const impactToken = url.searchParams.get("memoryImpact") ?? undefined;
      if (impactToken !== undefined && !/^[a-f0-9]{64}$/u.test(impactToken)) throw new HarnessError("invalidInput");
      await conversations.delete(principal, id, impactToken);
      return {};
    }
    const input = method === "GET" ? {} : await readJsonBody(req, 512 * 1024);
    if (!id) {
      if (method === "GET") return { conversations: await conversations.list(principal) };
      if (method === "POST") return createConversation(conversations, principal, input);
      throw new HarnessError("notFound", 404);
    }
    if (segments.length === 2 && action && memoryAction) {
      const value = await memoryAction(context, principal, id, action, input);
      if (value !== undefined) return value;
    }
    if (action === "history" && method === "GET")
      return conversationHistory(conversations, principal, id, url.searchParams);
    if (action === "checkpoint" && method === "POST" && typeof input.text === "string") {
      await conversations.checkpoint(principal, id, input.text);
      return {};
    }
    if (!action && method === "GET")
      return conversations.snapshot(principal, id, snapshotOptions(url.searchParams.get("cursor")));
    if (!action && method === "PATCH") return updateConversation(conversations, principal, id, input);
    if (method !== "POST") throw new HarnessError("notFound", 404);
    return runAction(conversations, principal, id, segments, input);
  };
}
