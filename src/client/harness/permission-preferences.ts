import {
  HARNESS_PERMISSION_MODES,
  type HarnessPermissionMode,
  type HarnessPermissionPresentation,
  type HarnessRuntimeView,
  type HarnessConversation,
  type HarnessCapabilities,
} from "../../shared/harness/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { SessionControlView } from "../contracts/session-workspace.js";
import { LEGACY_CODEX_RUNTIME_ID } from "./legacy-codex-adapter.js";

const defaultPermissionMessages = {
  ask: ["harness.permissionAsk", "harness.permissionAskDescription"],
  "accept-edits": ["harness.permissionClaudeEdit", "harness.permissionAcceptEditsDescription"],
  plan: ["harness.permissionClaudePlan", "harness.permissionClaudePlanDescription"],
  "always-approve": ["harness.permissionAlways", "harness.permissionAlwaysDescription"],
  "deny-unapproved": ["harness.permissionClaudeDeny", "harness.permissionClaudeDenyDescription"],
  "full-access": ["common.fullAccess", "common.unrestrictedAccessToTheInternetAndAnyFileOnYour"],
} as const;

interface PermissionSelection {
  id: string | null;
  sessionId: string;
  runtime:
    | (Pick<HarnessRuntimeView, "id" | "presentation"> & {
        capabilities: Pick<HarnessCapabilities, "permissionModes"> | null;
      })
    | undefined;
  managed: boolean;
  conversation: Pick<HarnessConversation, "permissionMode" | "activeRunId"> | undefined;
}

function permissionKey(selection: PermissionSelection) {
  return `${selection.sessionId}:${selection.runtime?.id ?? "pending"}`;
}

/** New-session choices and in-flight writes stay bound to the session and runtime that initiated them. */
export class HarnessPermissionPreferences {
  private readonly drafts = new Map<string, HarnessPermissionMode>();
  private readonly saving = new Set<string>();

  constructor(
    private readonly t: Translate,
    private readonly session: {
      capture(): PermissionSelection;
      save(id: string, mode: HarnessPermissionMode): Promise<void>;
      changed(): void;
    },
  ) {}

  controls(view: SessionControlView): SessionControlView {
    const selection = this.session.capture();
    if (!selection.managed) return { ...view, sessionId: selection.sessionId, runtimeId: LEGACY_CODEX_RUNTIME_ID };
    const { runtime, conversation, sessionId } = selection;
    const available = runtime?.capabilities?.permissionModes ?? [];
    const presentation = runtime?.presentation?.permissions;
    const showUnavailable = presentation?.showUnavailableModes === true;
    const allowed = view.permissions.some((item) => item.id === "full-access" && item.allowed);
    const key = permissionKey(selection);
    const busy = Boolean(conversation?.activeRunId) || this.saving.has(key);
    return {
      ...view,
      sessionId,
      runtimeId: runtime?.id,
      permission: conversation?.permissionMode ?? this.drafts.get(key) ?? "ask",
      permissionOwner: "harness",
      permissionHint: "harness.permissionUnavailable",
      settingsHint: "harness.permissionNextTurn",
      permissions: (showUnavailable ? HARNESS_PERMISSION_MODES : available).map((mode) =>
        this.option(mode, available.includes(mode), presentation, allowed, busy),
      ),
    };
  }

  private option(
    mode: HarnessPermissionMode,
    offered: boolean,
    presentation: HarnessPermissionPresentation | undefined,
    allowFullAccess: boolean,
    busy: boolean,
  ) {
    const labels = presentation?.modeLabels;
    const [label, description] =
      labels && Object.hasOwn(labels, mode) && labels[mode] ? labels[mode] : defaultPermissionMessages[mode];
    const fullAccessBlocked = mode === "full-access" && !allowFullAccess;
    const reasons = presentation?.unavailableReasons;
    const reason =
      presentation?.showUnavailableModes && reasons
        ? !offered
          ? reasons.notOffered
          : fullAccessBlocked
            ? reasons.fullAccessRestricted
            : null
        : null;
    return {
      id: mode,
      label: this.t(label),
      description: this.t(description),
      allowed: offered && !busy && !fullAccessBlocked,
      ...(reason ? { unavailableReason: this.t(reason) } : {}),
    };
  }

  async apply(sessionId: string, mode: string) {
    const selection = this.session.capture();
    if (!selection.managed) return false;
    if (sessionId !== selection.sessionId) throw Error(this.t("sessionview.sessionChanged"));
    const permission = selection.runtime?.capabilities?.permissionModes?.find((value) => value === mode);
    if (!permission) throw Error(this.t("harness.errorCapabilityUnavailable"));
    const key = permissionKey(selection);
    if (this.saving.has(key)) return true;
    this.saving.add(key);
    try {
      if (selection.id) await this.session.save(selection.id, permission);
      else this.drafts.set(key, permission);
    } finally {
      this.saving.delete(key);
      this.session.changed();
    }
    return true;
  }

  forNewConversation() {
    const key = permissionKey(this.session.capture());
    return {
      mode: () => this.drafts.get(key) ?? "ask",
      committed: () => this.drafts.delete(key),
    };
  }
}
