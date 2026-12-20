export function conversationVisible() {
  const page = document.body?.dataset.workbenchPage;
  return !document.hidden && (!page || ["task", "new", "create", "creation"].includes(page));
}
