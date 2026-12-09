let managedPrefix = "";

export function configureAttachmentUrls(prefix = "") {
  managedPrefix = typeof prefix === "string" ? prefix : "";
}

export function canonicalAttachmentUrl(value: string | URL | null | undefined, prefix = managedPrefix) {
  if (value == null) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    url.search = "";
    url.hash = "";
    return prefix && url.href.startsWith(prefix) ? url.href : null;
  } catch {
    return null;
  }
}

export function attachmentDisplayUrl<T extends string | URL | null | undefined>(value: T) {
  const canonical = canonicalAttachmentUrl(value);
  return canonical ? `/api/attachments/read?url=${encodeURIComponent(canonical)}` : value;
}

export function attachmentUrlName(value: string | URL | null | undefined) {
  if (value == null) return "Attachment";
  try {
    return decodeURIComponent(new URL(value).pathname.split("/").at(-1) || "") || "Attachment";
  } catch {
    return "Attachment";
  }
}

/** The two application-owned immutable material routes are not filesystem paths or external URLs. */
export function ownedMaterialUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return /^\/api\/(?:chat-materials|creation-materials)\/original\?id=[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
    value,
  )
    ? value
    : null;
}
