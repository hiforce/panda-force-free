export interface GitAccess {
  mode: "strict" | "public" | "private";
  ports: number[];
  trusted: string[];
  revision: number;
  managed: boolean;
}

function repositoryBindingName(repository: string) {
  return ("SSH · " + repository).slice(0, 120).trimEnd();
}

// Existing repository bindings predate an explicit origin field. Keep named
// credentials and group scopes selectable even when they use the same key.
export function isLocalKeyBinding(item: import("./contracts.js").ConnectorView) {
  return Boolean(
    item.containerKeyFingerprint &&
    item.typeId === "git-repository" &&
    item.settings.method === "ssh" &&
    !item.settings.repositoryScope &&
    item.settings.repository &&
    item.name === repositoryBindingName(item.settings.repository),
  );
}
