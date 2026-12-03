import { createLatestRequestGate } from "../../core/request-generation.js";
import type { DocumentTreeIndex } from "./tree-model.js";

/** Owns the project mount and the URL for the authoring workspace. */
export class AuthoringWorkspaceRoute {
  private readonly reads = createLatestRequestGate();
  private capabilities: AbortController | null = null;
  private mountedProject = "";
  private inProject = false;
  private sourceView = false;
  private requested = "";

  constructor(private readonly root: HTMLElement) {}

  get project() {
    return this.mountedProject;
  }
  get embedded() {
    return this.inProject;
  }
  get sources() {
    return this.sourceView;
  }
  get requestedDocument() {
    return this.requested;
  }

  mount(host: HTMLElement, embedded: boolean) {
    this.inProject = embedded;
    host.replaceChildren(this.root);
  }

  isMounted(host: HTMLElement, project: string, embedded: boolean) {
    return this.root.parentElement === host && this.mountedProject === project && this.inProject === embedded;
  }

  invalidate() {
    this.reads.next();
    this.capabilities?.abort();
    this.capabilities = null;
  }

  capture() {
    const generation = this.reads.current;
    return () => this.reads.isCurrent(generation);
  }

  begin(project: string, requested: string) {
    this.invalidate();
    this.sourceView = false;
    this.mountedProject = project;
    this.requested = requested;
    this.capabilities = new AbortController();
    return { current: this.capture(), signal: this.capabilities.signal };
  }

  private activeAddress() {
    const url = new URL(location.href);
    const key = this.inProject ? "id" : "project";
    const path = this.inProject ? "/project" : "/documents";
    return url.pathname === path && url.searchParams.get(key) === this.project ? url : null;
  }

  requestsSources() {
    return this.activeAddress()?.searchParams.get("view") === "sources";
  }

  enterSources(clear: () => void, focus: () => void, present: () => void) {
    if (!this.activeAddress()) return;
    clear();
    this.sourceView = true;
    focus();
    const url = this.activeAddress();
    if (!url) return;
    url.searchParams.set("view", "sources");
    url.searchParams.delete("document");
    history.replaceState(history.state, "", url);
    present();
  }

  leaveSources(reload: () => Promise<void>) {
    const url = this.activeAddress();
    if (!url) return;
    url.searchParams.delete("view");
    history.replaceState(history.state, "", url);
    return reload();
  }

  addressDocument(id: string) {
    const url = this.activeAddress();
    if (!url) return;
    if (id) url.searchParams.set("document", id);
    else url.searchParams.delete("document");
    history.replaceState(history.state, "", url);
    this.requested = id;
  }

  consumeEdit() {
    const url = this.activeAddress();
    if (url?.searchParams.get("edit") !== "1") return false;
    url.searchParams.delete("edit");
    history.replaceState(history.state, "", url);
    return true;
  }

  initialDocument(index: DocumentTreeIndex, requested: string, remembered: string) {
    if (requested || this.inProject) return requested;
    return index.byId.has(remembered) ? remembered : index.children.get(null)?.[0]?.documentId || "";
  }
}
