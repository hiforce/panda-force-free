import type { ApprovalChoice, ApprovalModel } from "../data-contracts.js";
import type { EngineEnvelope } from "./contracts.js";
import type { MessageId } from "../i18n/messages.js";
import { isRecord } from "../records.js";

type ApprovalEnvelope = Pick<EngineEnvelope, "params" | "method"> & { originalMethod?: string };

const stringValue = (value: unknown) => (typeof value === "string" && value ? value : null);

const hasDecision = (available: unknown, name: string) =>
  !Array.isArray(available) ||
  available.some((decision) => {
    if (typeof decision === "string") return decision === name;
    return decision && typeof decision === "object" && name in decision;
  });

export function normalizeApprovalRequest<Request extends ApprovalEnvelope>(request: Request) {
  const method = request?.method;
  if (method !== "execCommandApproval" && method !== "applyPatchApproval") return request;
  const p = request.params || {};
  return {
    ...request,
    originalMethod: method,
    method:
      method === "execCommandApproval" ? "item/commandExecution/requestApproval" : "item/fileChange/requestApproval",
    params: {
      ...p,
      threadId: p.threadId || stringValue(p.conversationId) || undefined,
      itemId: p.itemId || p.callId,
      command: Array.isArray(p.command)
        ? p.command
            .map((part: unknown) =>
              typeof part === "string" && /^[a-z0-9_./:=+,-]+$/i.test(part) ? part : JSON.stringify(part),
            )
            .join(" ")
        : p.command,
      ...(p.fileChanges ? { fileCount: Object.keys(p.fileChanges).length } : {}),
    },
  };
}

export function approvalDecisionResponse(request: ApprovalEnvelope, decision: unknown, kind: string): unknown {
  if (request.originalMethod === "execCommandApproval" || request.originalMethod === "applyPatchApproval") {
    const legacy =
      decision === "accept"
        ? "approved"
        : decision === "acceptForSession"
          ? "approved_for_session"
          : decision === "decline"
            ? { denied: { rejection: "Declined in PandaForce" } }
            : "abort";
    return { decision: legacy };
  }
  return kind === "permission" ? decision : { decision };
}

export function buildApprovalModel(request: ApprovalEnvelope): ApprovalModel {
  const normalized = normalizeApprovalRequest(request);
  const method = normalized.method;
  const params = normalized.params || {};
  const available = params.availableDecisions;
  const base: Pick<ApprovalModel, "reason" | "cwd" | "command" | "primary" | "deny" | "cancel" | "leading" | "scoped"> =
    {
      reason: stringValue(params.reason),
      cwd: stringValue(params.cwd),
      command: stringValue(params.command),
      primary: { label: "Allow once", labelKey: "common.allowOnce", decision: "accept" },
      deny: { label: "Deny", labelKey: "common.deny", decision: "decline" },
      cancel: null,
      leading: null,
      scoped: null,
    };

  if (method === "item/commandExecution/requestApproval") {
    let scoped: ApprovalChoice | null = hasDecision(available, "acceptForSession")
      ? { label: "Allow this conversation", labelKey: "common.allowThisConversation", decision: "acceptForSession" }
      : null;
    const execPolicy = params.proposedExecpolicyAmendment;
    if (
      Array.isArray(execPolicy) &&
      execPolicy.length &&
      execPolicy.every((part: unknown) => typeof part === "string" && !/[\r\n]/.test(part))
    ) {
      scoped = {
        label: "Allow similar commands",
        labelKey: "common.allowSimilarCommands",
        decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: execPolicy } },
      };
    }
    const network = isRecord(params.networkApprovalContext) ? params.networkApprovalContext : null;
    const host = stringValue(network?.host);
    const proposed = params.proposedNetworkPolicyAmendments;
    const amendments = Array.isArray(proposed) ? proposed.filter(isRecord) : [];
    const amendment = amendments.find((entry) => entry.action === "allow") ?? amendments[0];
    if (amendment && hasDecision(available, "applyNetworkPolicyAmendment")) {
      const amendmentHost = stringValue(amendment.host);
      const leading: ApprovalChoice = {
        label: amendmentHost ? `Always allow ${amendmentHost}` : "Always allow",
        labelKey: amendmentHost ? "approvals.alwaysAllowHost" : "common.alwaysAllow",
        labelValues: { host: amendmentHost || "" },
        decision: { applyNetworkPolicyAmendment: { network_policy_amendment: amendment } },
      };
      return {
        ...base,
        kind: "network",
        identity: "Internet access",
        identityKey: "common.internetAccess",
        title: `Allow ChatGPT to connect to ${host || amendmentHost || "the internet"}?`,
        titleKey: "approvals.networkTitle",
        titleValues: { host: host || amendmentHost || "internet" },
        subtitleKey: "approvals.networkSubtitle",
        subtitleValues: { host: host || amendmentHost || "internet" },
        subtitle: `${host || amendmentHost} isn't on the current network allowlist`,
        scoped: hasDecision(available, "acceptForSession")
          ? { label: "Allow this conversation", labelKey: "common.allowThisConversation", decision: "acceptForSession" }
          : null,
        leading,
      };
    }
    return {
      ...base,
      kind: network ? "network" : "exec",
      identity: network ? "Internet access" : "Terminal",
      identityKey: network ? "common.internetAccess" : "common.terminal",
      title: network ? `Allow ChatGPT to connect to ${host || "the internet"}?` : "Allow ChatGPT to run this command?",
      titleKey: network ? "approvals.networkTitle" : "approvals.allowCommandTitle",
      titleValues: { host: host || "internet" },
      subtitleKey: host ? "approvals.networkSubtitle" : null,
      subtitleValues: host ? { host } : undefined,
      subtitle: host ? `${host} isn't on the current network allowlist` : stringValue(params.cwd),
      scoped,
    };
  }

  if (method === "item/fileChange/requestApproval") {
    return {
      ...base,
      kind: "patch",
      identity: "Edit files",
      identityKey: "common.editFiles",
      title: `Allow ChatGPT to edit the following ${params.fileCount === 1 ? "file" : "files"}?`,
      titleKey: "approvals.editFilesTitle",
      titleValues: { count: typeof params.fileCount === "number" ? params.fileCount : 0 },
      subtitle: stringValue(params.grantRoot),
      scoped: hasDecision(available, "acceptForSession")
        ? { label: "Allow all edits", labelKey: "common.allowAllEdits", decision: "acceptForSession" }
        : null,
    };
  }

  if (method === "item/permissions/requestApproval") {
    const permissions = isRecord(params.permissions) ? params.permissions : {};
    const rows = permissionRows(permissions);
    const network = allowedNetwork(permissions);
    const reads = rows.filter((row) => row.label === "Read").map((row) => row.value);
    const writes = rows.filter((row) => row.label === "Write").map((row) => row.value);
    const paths = [...new Set([...reads, ...writes])].join(", ");
    let action = network ? "connect to the internet" : "";
    const fileAction =
      reads.length && writes.length
        ? `view and edit the contents of ${paths}`
        : writes.length
          ? `edit the contents of ${paths}`
          : reads.length
            ? `view the contents of ${paths}`
            : "";
    if (action && fileAction) action += ` and ${fileAction}`;
    else action ||= fileAction || "use additional permissions";
    const decision = (scope: "turn" | "session") => ({ permissions, scope, strictAutoReview: false });
    return {
      ...base,
      kind: "permission",
      identity: network && !fileAction ? "Internet access" : "Permissions",
      identityKey: network && !fileAction ? "common.internetAccess" : "common.permissions",
      title: `Allow ChatGPT to ${action}?`,
      titleKey: "approvals.permissionsTitle",
      subtitle: stringValue(params.reason),
      reason: null,
      primary: { label: "Allow once", labelKey: "common.allowOnce", decision: decision("turn") },
      scoped: {
        label: "Allow this conversation",
        labelKey: "common.allowThisConversation",
        decision: decision("session"),
      },
      deny: { label: "Deny", labelKey: "common.deny", decision: { permissions: {}, scope: "turn" } },
      cancel: null,
      permissions,
    };
  }

  throw new Error(`Unsupported approval request: ${method}`);
}

function allowedNetwork(permissions: Record<string, unknown>) {
  return isRecord(permissions.network) && permissions.network.enabled === true;
}

interface PermissionRow {
  label: string;
  labelKey: MessageId;
  value: string;
  valueKey?: MessageId;
}

export function permissionRows(value: unknown = {}): PermissionRow[] {
  const permissions = isRecord(value) ? value : {};
  const rows: PermissionRow[] = [];
  if (allowedNetwork(permissions))
    rows.push({
      label: "Network",
      labelKey: "common.network",
      value: "Allow network access",
      valueKey: "common.allowNetworkAccess",
    });
  const fs = isRecord(permissions.fileSystem) ? permissions.fileSystem : {};
  for (const [field, label, labelKey] of [
    ["read", "Read", "common.read"],
    ["write", "Write", "common.write"],
  ] as const) {
    const paths = fs[field];
    if (Array.isArray(paths))
      for (const path of paths) if (typeof path === "string") rows.push({ label, labelKey, value: path });
  }
  for (const entry of Array.isArray(fs.entries) ? fs.entries.filter(isRecord) : []) {
    const access = stringValue(entry.access);
    const location = isRecord(entry.path) ? entry.path : {};
    const special = isRecord(location.value) ? location.value.kind : null;
    const path = stringValue(location.path) || stringValue(location.pattern) || stringValue(special) || "File system";
    rows.push({
      label: access ? access[0].toUpperCase() + access.slice(1) : "Access",
      labelKey: access === "read" ? "common.read" : access === "write" ? "common.write" : "common.access",
      value: path,
    });
  }
  return rows;
}
