export function projectCreationPath(scope: string, kind = "all", document = "", edit = false) {
  const query = new URLSearchParams({ id: scope });
  if (kind === "document") query.set("tab", "documents");
  else if (kind !== "all") query.set("kind", kind);
  if (document) query.set("document", document);
  if (edit) query.set("edit", "1");
  return "/project?" + query;
}
