import type { DocumentRecord, DocumentSpace } from "../../../shared/documents/contracts.js";
import type { DocumentPlacement } from "../../../shared/documents/placements.js";
import type { EditorialReceipt } from "../../../shared/editorial/contracts.js";
import type { DocumentSourceActionResult } from "../../../shared/editorial/document-action.js";
import type { Translate } from "../../../shared/i18n/messages.js";
import { errorText } from "../../i18n/index.js";
import type { DocumentPublicationActions } from "../action-port.js";
import { DocumentApiError } from "../api.js";
import { DocumentDialogs } from "../dialogs.js";
import { DocumentModal } from "../modal.js";
import { SourceProfileDialog } from "../source-profile.js";
import { publicationConfigurationApi } from "./configuration-api.js";
import { DocumentPlacementDialogs } from "./dialogs.js";
import type { DocumentPublicationScope, PublicationConfigurationApi } from "./port.js";
import { DocumentPublicationView, requiresPublicationDestination } from "./workspace-view.js";

export interface PublicationBuildActions {
  open(
    space: DocumentSpace,
    defaults?: { locale: string; returnFocus?: HTMLElement; scope?: DocumentPublicationScope },
  ): void;
  close(): void;
}
export interface PublicationWorkspaceOptions {
  building: PublicationBuildActions;
  channels?: DocumentPublicationActions;
  editorial?: {
    open(document: DocumentRecord, options?: { projectId?: string }): Promise<EditorialReceipt | null>;
    close(): void;
  };
  identityKey?: string;
  destinations?: { open(space: DocumentSpace, scope?: DocumentPublicationScope): void; close(): void };
}

interface PublicationSession {
  readonly api: PublicationConfigurationApi;
  readonly scope?: DocumentPublicationScope;
  readonly links: DocumentPlacementDialogs;
  readonly siteSettings: DocumentDialogs;
  readonly sourceProfile: SourceProfileDialog;
  finish(result: DocumentSourceActionResult | null): void;
  source: DocumentRecord;
  busy: boolean;
  catalog?: {
    projectId: string;
    placements: DocumentPlacement[];
    spaces: DocumentSpace[];
  };
}

export function createDocumentPublicationWorkspace(t: Translate, options: PublicationWorkspaceOptions) {
  return new DocumentPublicationWorkspace(t, options);
}

/** Owns the current document's publication settings and delegates execution to the nested workspaces. */
class DocumentPublicationWorkspace {
  private readonly view: DocumentPublicationView;
  private readonly modal: DocumentModal;
  private session?: PublicationSession;

  constructor(
    private readonly t: Translate,
    private readonly options: PublicationWorkspaceOptions,
  ) {
    this.modal = new DocumentModal(t, "documentPlacementDialog");
    this.view = new DocumentPublicationView(
      t,
      () => this.close(),
      (trigger) => void this.run(trigger),
    );
  }

  open(source: DocumentRecord, { scope }: { scope?: DocumentPublicationScope } = {}) {
    this.close();
    const api = publicationConfigurationApi(scope, this.options.identityKey ?? "");
    const completion = Promise.withResolvers<DocumentSourceActionResult | null>();
    const session: PublicationSession = {
      api,
      scope,
      links: new DocumentPlacementDialogs(this.t, this.modal, api),
      siteSettings: new DocumentDialogs(this.t, this.modal, api.spaces),
      sourceProfile: new SourceProfileDialog(this.t, this.modal, api.spaces),
      finish: completion.resolve,
      source,
      busy: true,
    };
    this.session = session;
    this.view.open(source, Boolean(this.options.channels), Boolean(this.options.editorial));
    this.view.notice(this.t("documents.loadingPublicationLinks"));
    this.controls(session);
    void this.load(session);
    return completion.promise;
  }

  close(result: DocumentSourceActionResult | null = null) {
    const session = this.session;
    this.session = undefined;
    this.modal.close();
    this.options.building.close();
    this.options.destinations?.close();
    this.options.channels?.close();
    this.options.editorial?.close();
    this.view.close();
    session?.finish(result);
  }

  private controls(session: PublicationSession) {
    this.view.controls(session.catalog, session.busy, Boolean(session.api.recovery?.pending));
  }

  private report(session: PublicationSession, error: unknown) {
    if (this.session !== session) return;
    this.view.notice(
      errorText(error instanceof DocumentApiError ? error.payload : null, this.t, "documents.unavailable"),
      true,
    );
  }

  private async load(session: PublicationSession) {
    try {
      await this.refresh(session);
      if (this.session === session) this.view.notice("");
    } catch (error) {
      this.report(session, error);
    } finally {
      if (this.session === session) {
        session.busy = false;
        this.controls(session);
      }
    }
  }

  private async refresh(session: PublicationSession) {
    if (this.session !== session) return;
    const { api, source } = session;
    const [detail, origin, links] = await Promise.all([
      api.sources.detail(source.id),
      api.spaces.sourceProfile(source.spaceId),
      api.placements.list(source.id),
    ]);
    if (this.session !== session) return;
    const projectId = origin.space.projectId;
    const { spaces } = await api.spaces.spaces(projectId);
    if (this.session !== session) return;
    session.source = detail.document;
    session.catalog = { projectId, placements: links.placements, spaces };
    this.view.render(session.catalog, Boolean(this.options.destinations));
    this.controls(session);
  }

  private async run(trigger: HTMLButtonElement) {
    const session = this.session;
    const name = trigger.dataset.placementAction;
    if (!session || session.busy || !name) return;
    const id = trigger.dataset.id;
    session.busy = true;
    this.controls(session);
    this.view.notice("");
    try {
      await this.execute(session, name, id, trigger);
    } catch (error) {
      this.report(session, error);
    } finally {
      if (this.session === session) {
        session.busy = false;
        this.controls(session);
        if (name !== "build" && name !== "delivery") this.view.focusAction(name, id);
      }
    }
  }

  private async execute(session: PublicationSession, name: string, id: string | undefined, trigger: HTMLButtonElement) {
    if (name === "retry") {
      await session.api.recovery?.retry();
      return this.refresh(session);
    }
    if (name === "refresh") return this.refresh(session);
    const catalog = session.catalog;
    if (!catalog) return;
    if (name === "channels" || name === "spacing") return this.openSourceTool(session, name);
    const placement = catalog.placements.find((item) => item.id === id);
    const space = catalog.spaces.find((item) => item.id === placement?.spaceId);
    if (requiresPublicationDestination(name) && (!placement || !space))
      throw new DocumentApiError(404, { messageId: "documents.notFound" });

    if (name === "build" && placement && space) {
      this.options.building.open(space, { locale: placement.locale, returnFocus: trigger, scope: session.scope });
      return;
    }
    if (name === "delivery" && space) {
      this.options.destinations?.open(space, session.scope);
      return;
    }
    if (name === "history" && placement) return session.links.history(placement);
    if (await this.configure(session, catalog, name, placement, space)) await this.refresh(session);
  }

  private async openSourceTool(session: PublicationSession, name: "channels" | "spacing") {
    const { source, scope } = session;
    if (name === "channels") {
      const result = await this.options.channels?.open(source, { richtext: true, scope });
      if (this.session === session && result) this.close(result);
      return;
    }
    const receipt = await this.options.editorial?.open(
      source,
      scope?.storage === "files" ? { projectId: scope.projectId } : undefined,
    );
    if (this.session === session && receipt) this.close({ kind: "source-applied", receipt });
  }

  private async configure(
    session: PublicationSession,
    catalog: NonNullable<PublicationSession["catalog"]>,
    name: string,
    placement: DocumentPlacement | undefined,
    space: DocumentSpace | undefined,
  ) {
    if (name === "remove" && placement && space) await session.links.remove(placement, space.version);
    else if (name === "edit" && placement) await session.links.edit(session.source, catalog.spaces, placement);
    else if (name === "add") await session.links.edit(session.source, catalog.spaces);
    else if (name === "theme" && space) await session.siteSettings.theme(space);
    else if (name === "source-profile" && space) await session.sourceProfile.open(space);
    else if (name === "new-space") return this.createSite(session, catalog.projectId);
    else return false;
    return true;
  }

  private async createSite(session: PublicationSession, projectId: string) {
    const created = await session.siteSettings.space(projectId, { engine: "hexo", locale: session.source.locale });
    if (!created || this.session !== session) return false;
    await this.refresh(session);
    if (this.session !== session || !session.catalog) return false;
    if (!session.catalog.spaces.some(({ id }) => id === created.id))
      throw new DocumentApiError(404, { messageId: "documents.notFound" });
    await session.links.edit(session.source, session.catalog.spaces, undefined, created.id);
    return true;
  }
}
