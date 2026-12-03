import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { createLatestRequestGate } from "../core/request-generation.js";
import { errorText } from "../i18n/index.js";
import { PluginApiError } from "../plugins/api.js";

interface ImportSessionPresentation<Approval> {
  controls(busy: boolean): void;
  notice(text: string, failed?: boolean): void;
  showApproval(approval: Approval): void;
  clearApproval(): void;
  changed(): void;
  errorMessage: MessageId;
}

/** One mounted import owns the reviewed input and the identity reused for an uncertain approval. */
export class TemplateImportSession<Approval> {
  private readonly generation = createLatestRequestGate();
  private approval: { value: Approval; operationId: string } | null = null;
  private working = false;

  constructor(
    private readonly t: Translate,
    private readonly view: ImportSessionPresentation<Approval>,
  ) {}

  get busy() {
    return this.working;
  }

  reset() {
    this.generation.next();
    this.working = false;
    this.approval = null;
  }

  clearApproval() {
    this.approval = null;
    this.view.clearApproval();
  }

  load<T>(loader: () => Promise<T>, show: (value: T) => void) {
    return this.run(async (current) => {
      const value = await loader();
      if (current()) show(value);
    });
  }

  review(loader: () => Promise<Approval>) {
    return this.load(loader, (value) => {
      this.approval = { value, operationId: crypto.randomUUID() };
      this.view.showApproval(value);
      this.view.notice(this.t("plugins.readyForReview"));
    });
  }

  async install(install: (value: Approval, operationId: string) => Promise<unknown>) {
    const accepted = this.approval;
    if (!accepted) return;
    await this.run(async (current) => {
      await install(accepted.value, accepted.operationId);
      this.view.changed();
      if (!current()) return;
      this.clearApproval();
      this.view.notice(this.t("plugins.installed"));
    });
  }

  private async run(work: (current: () => boolean) => Promise<void>) {
    if (this.working) return;
    const generation = this.generation.current;
    const current = () => this.generation.isCurrent(generation);
    this.working = true;
    this.view.controls(true);
    this.view.notice(this.t("plugins.working"));
    try {
      await work(current);
    } catch (error) {
      if (current())
        this.view.notice(
          errorText(error instanceof PluginApiError ? error.payload : null, this.t, this.view.errorMessage),
          true,
        );
    } finally {
      if (current()) {
        this.working = false;
        this.view.controls(false);
      }
    }
  }
}

export function paintTemplateImportNotice(
  host: HTMLElement,
  attribute: "data-import-notice" | "data-native-notice" | "data-office-notice",
  text: string,
  failed: boolean,
) {
  let target = host.querySelector<HTMLElement>(`[${attribute}]`);
  if (!target) {
    target = document.createElement("p");
    target.setAttribute(attribute, "");
    target.setAttribute("role", "status");
    host.replaceChildren(target);
  }
  target.textContent = text;
  target.dataset.error = String(failed);
}
