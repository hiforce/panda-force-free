// Keep the published translation IDs stable for installed manifests.
export const defaultPermissionMessages = {
  ask: ["harness.permissionAsk", "harness.permissionAskDescription"],
  "accept-edits": ["harness.permissionClaudeEdit", "harness.permissionAcceptEditsDescription"],
  plan: ["harness.permissionClaudePlan", "harness.permissionClaudePlanDescription"],
  "always-approve": ["harness.permissionAlways", "harness.permissionAlwaysDescription"],
  "deny-unapproved": ["harness.permissionClaudeDeny", "harness.permissionClaudeDenyDescription"],
  "full-access": ["common.fullAccess", "common.unrestrictedAccessToTheInternetAndAnyFileOnYour"],
} as const;

const providerPermissionMessages = [
  "harness.permissionClaudeEditDescription",
  "harness.permissionClaudeAuto",
  "harness.permissionClaudeAutoDescription",
  "harness.permissionClaudeNotOffered",
  "harness.permissionClaudeFullRestricted",
] as const;
export const HARNESS_PERMISSION_MESSAGE_IDS = Object.freeze([
  ...Object.values(defaultPermissionMessages).flat(),
  ...providerPermissionMessages,
]);
export type HarnessPermissionMessageId = (typeof HARNESS_PERMISSION_MESSAGE_IDS)[number];
