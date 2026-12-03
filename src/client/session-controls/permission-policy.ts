import type { PermissionPolicy, PermissionProfile } from "../../shared/engine/types.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";

interface LegacyPermission extends PermissionPolicy {
  kind: "legacy";
  label: MessageId;
  description: MessageId;
  icon: string;
}

const legacyModes = {
  default: {
    kind: "legacy",
    label: "common.askForApproval",
    description: "common.alwaysAskForPermissionBeforeEditingExternalFilesOrUsing",
    icon: "shield",
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    sandbox: "workspace-write",
  },
  "guardian-approvals": {
    kind: "legacy",
    label: "common.approveForMe",
    description: "common.onlyAskForActionsDetectedAsPotentiallyUnsafe",
    icon: "shield",
    approvalPolicy: "on-request",
    approvalsReviewer: "auto_review",
    sandbox: "workspace-write",
  },
  "full-access": {
    kind: "legacy",
    label: "common.fullAccess",
    description: "common.unrestrictedAccessToTheInternetAndAnyFileOnYour",
    icon: "terminal",
    approvalPolicy: "never",
    approvalsReviewer: "user",
    sandbox: "danger-full-access",
  },
} as const satisfies Record<string, LegacyPermission>;

const profilePrefix = "profile:";
const reservedProfiles = new Set([...Object.keys(legacyModes), "custom"]);
const defaultPermission = { ...legacyModes.default, mode: "default", allowed: true } as const;

interface PermissionCapabilities {
  autoReview: boolean;
  fullAccess: boolean;
  profiles: readonly PermissionProfile[];
}

export type SessionPermission =
  | (LegacyPermission & { mode: string; allowed: boolean })
  | {
      kind: "profile";
      mode: string;
      profileId: string;
      label: string;
      description?: string;
      icon: string;
      allowed: boolean;
    };

export function chooseSessionPermission(mode: string, capabilities: PermissionCapabilities): SessionPermission | null {
  if (Object.hasOwn(legacyModes, mode)) {
    const choice = legacyModes[mode as keyof typeof legacyModes];
    const allowed =
      mode === "full-access" ? capabilities.fullAccess : mode !== "guardian-approvals" || capabilities.autoReview;
    return { ...choice, mode, allowed };
  }
  if (!mode.startsWith(profilePrefix)) return null;
  const id = mode.slice(profilePrefix.length);
  const profile = capabilities.profiles.find((item) => item.id === id);
  return profile
    ? {
        kind: "profile",
        mode,
        profileId: profile.id,
        label: profile.id,
        description: profile.description,
        icon: "file",
        allowed: profile.allowed !== false,
      }
    : null;
}

export function listedSessionPermissions(capabilities: PermissionCapabilities) {
  const modes = ["default"];
  if (capabilities.autoReview) modes.push("guardian-approvals");
  if (capabilities.fullAccess) modes.push("full-access");
  modes.push(...capabilities.profiles.map((profile) => profilePrefix + profile.id));
  return modes.map((mode) => chooseSessionPermission(mode, capabilities)).filter((choice) => choice !== null);
}

export function normalizeSessionPermission(choice: SessionPermission | null) {
  return choice?.allowed ? choice : defaultPermission;
}

export function normalizePermissionProfiles(profiles: readonly PermissionProfile[]) {
  const seen = new Set<string>();
  return (Array.isArray(profiles) ? profiles : []).flatMap((profile: PermissionProfile) => {
    if (!profile || typeof profile.id !== "string") return [];
    const id = profile.id.trim(),
      key = id.toLocaleLowerCase();
    if (!id || id.startsWith(":") || reservedProfiles.has(key) || seen.has(key)) return [];
    seen.add(key);
    return [
      {
        id,
        description: typeof profile.description === "string" ? profile.description : "",
        allowed: profile.allowed !== false,
      },
    ];
  });
}

export function sessionPermissionLabel(choice: SessionPermission, t: Translate) {
  return choice.kind === "legacy" ? t(choice.label) : choice.label;
}

export function sessionPermissionDescription(choice: SessionPermission, t: Translate) {
  if (!choice.allowed) return t("common.notAllowedByManagedSettings");
  return choice.kind === "legacy" ? t(choice.description) : choice.description || t("common.customPermissionProfile");
}

export function threadPermissionPolicy(choice: SessionPermission): PermissionPolicy {
  if (choice.kind === "profile") return { permissions: choice.profileId };
  const { approvalPolicy, approvalsReviewer, sandbox } = choice;
  return { approvalPolicy, approvalsReviewer, sandbox };
}

export function turnPermissionPolicy(choice: SessionPermission, cwd: string): PermissionPolicy {
  if (choice.kind === "profile")
    return { permissions: choice.profileId, approvalPolicy: null, approvalsReviewer: null };
  const { approvalPolicy, approvalsReviewer, sandbox } = choice;
  return {
    permissions: null,
    approvalPolicy,
    approvalsReviewer,
    sandboxPolicy:
      sandbox === "danger-full-access"
        ? { type: "dangerFullAccess" }
        : {
            type: "workspaceWrite",
            writableRoots: cwd ? [cwd] : [],
            networkAccess: false,
            excludeTmpdirEnvVar: false,
            excludeSlashTmp: false,
          },
  };
}
