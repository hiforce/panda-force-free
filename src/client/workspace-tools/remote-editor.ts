import type { Translate } from "../../shared/i18n/messages.js";
import type {
  RemoteConnection,
  RemoteConnectionInput,
  RemoteHost,
  RemoteHostKey,
} from "../../shared/workspace-tools/remote.js";
import { createLatestRequestGate } from "../core/request-generation.js";
import { confirmAction } from "../ui/confirmation-dialog.js";
import { remoteApi, RemoteApiError } from "./remote-api.js";
import { RemoteEditorView, type RemoteEditorAction, type RemoteEditorOperation } from "./remote-editor-view.js";

class RemoteConnectionEditor {
  private readonly view: RemoteEditorView;
  private readonly id: string;
  private readonly lifetime = new AbortController();
  private readonly endpoint = createLatestRequestGate();
  private pending = false;
  private candidate?: RemoteHostKey;
  private confirmed?: RemoteHostKey;
  private attempt?: { signature: string; operationId: string };

  constructor(
    t: Translate,
    private readonly change: () => void,
    private readonly profile?: RemoteConnection,
  ) {
    this.view = new RemoteEditorView(t, profile);
    this.id = profile?.id ?? crypto.randomUUID();
    this.render();
    this.view.show({
      submit: () => this.submit(),
      cancel: () => this.cancel(),
      closed: () => this.close(),
      back: () => this.editDetails(),
      recheck: () => this.probe("recheck"),
      remove: () => void this.remove(),
      changed: (endpoint) => this.detailsChanged(endpoint),
    });
  }

  close() {
    if (this.lifetime.signal.aborted) return;
    this.lifetime.abort();
    this.attempt = undefined;
    this.view.dispose();
  }

  private get active() {
    return this.view.isOpen && !this.lifetime.signal.aborted;
  }

  private matchesTarget(key: RemoteHost | undefined) {
    const { host, port } = this.view.target;
    return key?.host === host && key?.port === port;
  }

  private currentHostKey() {
    return this.matchesTarget(this.confirmed)
      ? this.confirmed?.hostKey
      : this.matchesTarget(this.profile)
        ? this.profile?.hostKey
        : undefined;
  }

  private needsCredential(hostKey?: string) {
    const profile = this.profile;
    return (
      !profile ||
      profile.method !== this.view.method ||
      !this.matchesTarget(profile) ||
      profile.username !== this.view.username.trim() ||
      hostKey !== profile.hostKey
    );
  }

  private render() {
    const hostKey = this.currentHostKey();
    this.view.render({
      reviewing: Boolean(this.candidate),
      savedHost: this.matchesTarget(this.profile),
      needsCredential: this.needsCredential(hostKey),
      hostKnown: Boolean(hostKey),
    });
  }

  private detailsChanged(endpoint: boolean) {
    if (endpoint) this.endpoint.next();
    if (this.confirmed && !this.matchesTarget(this.confirmed)) this.confirmed = undefined;
    if (this.candidate && !this.matchesTarget(this.candidate)) this.editDetails();
    else if (!this.pending) this.render();
  }

  private editDetails() {
    this.candidate = undefined;
    this.view.showError();
    this.render();
    this.view.focusHost();
  }

  private cancel() {
    if (this.pending) return;
    if (this.candidate) this.editDetails();
    else this.close();
  }

  private async run(
    action: RemoteEditorAction,
    operation: RemoteEditorOperation,
    work: () => Promise<void>,
    relevant = () => true,
  ) {
    if (this.pending || !this.active) return;
    this.pending = true;
    this.view.busy(action, operation);
    try {
      await work();
    } catch (cause) {
      if (this.active && relevant())
        this.view.showError(cause instanceof RemoteApiError ? cause.messageId : "remoteTools.unavailable");
    } finally {
      this.pending = false;
      if (this.active) {
        this.view.busy(action);
        this.render();
      }
    }
  }

  private probe(action: "submit" | "recheck") {
    const target = this.view.target;
    const endpoint = this.endpoint.current;
    const relevant = () => this.endpoint.isCurrent(endpoint) && this.matchesTarget(target);
    void this.run(
      action,
      "probe",
      async () => {
        const received = await remoteApi.hostKey(target, this.lifetime.signal);
        if (!this.active || !relevant() || !this.matchesTarget(received)) return;
        this.candidate = received;
        const changed = Boolean(
          this.profile && this.matchesTarget(this.profile) && this.profile.hostKey !== received.hostKey,
        );
        this.view.presentHostKey(received, changed);
      },
      relevant,
    );
  }

  private submit() {
    if (this.pending || !this.active) return;
    const candidate = this.candidate;
    if (candidate && !this.matchesTarget(candidate)) return this.editDetails();
    const hostKey = candidate?.hostKey ?? this.currentHostKey();
    if (!hostKey) return this.probe("submit");
    const credential = this.view.credential;
    if (candidate && this.needsCredential(hostKey) && !credential) {
      this.confirmed = candidate;
      this.editDetails();
      this.view.showError("remoteTools.missingCredential");
      this.view.focusCredential();
      return;
    }
    const data: Omit<RemoteConnectionInput, "operationId"> = {
      id: this.id,
      version: this.profile?.version ?? 0,
      name: this.view.name,
      ...this.view.target,
      username: this.view.username,
      hostKey,
      credential,
    };
    const signature = JSON.stringify(data);
    if (signature !== this.attempt?.signature) this.attempt = { signature, operationId: crypto.randomUUID() };
    const { operationId } = this.attempt;
    void this.run("submit", "commit", async () => {
      await remoteApi.save({ ...data, operationId });
      this.done();
    });
  }

  private async remove() {
    const profile = this.profile;
    if (!profile || this.pending || !this.active) return;
    const accepted = await confirmAction({
      title: "remoteTools.remove",
      message: "remoteTools.removeConfirm",
      values: { name: profile.name },
      confirmText: "remoteTools.remove",
      cancelText: "common.cancel",
      signal: this.lifetime.signal,
    });
    if (!accepted || !this.active) return;
    await this.run("remove", "commit", async () => {
      await remoteApi.remove(profile);
      this.done();
    });
  }

  private done() {
    if (!this.active) return;
    this.close();
    this.change();
  }
}

export function editRemote(t: Translate, change: () => void, profile?: RemoteConnection) {
  const editor = new RemoteConnectionEditor(t, change, profile);
  return () => editor.close();
}
