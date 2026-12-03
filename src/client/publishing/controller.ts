import type { DocumentRecord } from "../../shared/documents/contracts.js";
import type { DocumentSourceActionResult } from "../../shared/editorial/document-action.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { ChannelTemplateDescriptor } from "../../shared/presentation/templates.js";
import { templateReference } from "../../shared/presentation/templates.js";
import {
  type VariantDetail,
  type VariantExport,
  type VariantSummary,
  variantSummary,
} from "../../shared/publishing/variants.js";
import type { DocumentPublicationScope } from "../documents/publication/port.js";
import { errorText } from "../i18n/index.js";
import { publishingApiFor, PublishingApiError } from "./api.js";
import { copyVariant, downloadVariant } from "./transfer.js";
import { PublishingWorkspaceView } from "./workspace-view.js";

interface PublishingOptions {
  richtext?: boolean;
  scope?: DocumentPublicationScope;
}

interface SocialPublishing {
  open(spaceId: string, variantId: string, title: string): void;
  close(): void;
}

interface PublishingSession {
  source: DocumentRecord;
  api: ReturnType<typeof publishingApiFor>;
  richtext: boolean;
  finish(content: DocumentSourceActionResult | null): void;
  busy: boolean;
  detail: VariantDetail | null;
  versions: VariantSummary[];
  templates: ChannelTemplateDescriptor[];
}

export function createPublishingWorkspace(t: Translate, social: SocialPublishing) {
  return new PublishingWorkspace(t, social);
}

/** Each open owns its document, mutations and completion. Detached requests never render into a different session. */
class PublishingWorkspace {
  private readonly view: PublishingWorkspaceView;
  private session?: PublishingSession;

  constructor(
    private readonly t: Translate,
    private readonly social: SocialPublishing,
  ) {
    this.view = new PublishingWorkspaceView(t, {
      close: () => this.close(),
      selectionChanged: () => {
        if (this.session) this.view.renderTemplates(this.session);
      },
      run: (action, postIndex) => void this.run(action, postIndex),
    });
  }

  open(source: DocumentRecord, options: PublishingOptions = {}): Promise<DocumentSourceActionResult | null> {
    this.close();
    const completion = Promise.withResolvers<DocumentSourceActionResult | null>();
    const session: PublishingSession = {
      source,
      api: publishingApiFor(options.scope?.storage === "files" ? options.scope.projectId : undefined),
      richtext: Boolean(options.richtext),
      finish: completion.resolve,
      busy: false,
      detail: null,
      versions: [],
      templates: [],
    };
    this.session = session;
    this.view.open(source.title, session.richtext);
    this.view.controls(session);
    this.loadCatalog(session);
    return completion.promise;
  }

  close(content: DocumentSourceActionResult | null = null) {
    const session = this.session;
    this.session = undefined;
    this.social.close();
    this.view.close();
    session?.finish(content);
  }

  private loadCatalog(session: PublishingSession) {
    const failed = (error: unknown) => this.failure(session, error);
    void session.api
      .templates()
      .then(({ templates }) => {
        if (this.session !== session) return;
        session.templates = templates;
        this.view.renderTemplates(session, this.view.selectedTemplate().reference || undefined);
      })
      .catch(failed);
    void session.api
      .list(session.source.id)
      .then(({ variants }) => {
        if (this.session !== session) return;
        const known = new Set(session.versions.map(({ id }) => id));
        session.versions.push(...variants.filter(({ id }) => !known.has(id)));
        this.view.renderHistory(session);
      })
      .catch(failed);
  }

  private failure(session: PublishingSession, error: unknown) {
    if (this.session !== session) return;
    this.view.status(
      errorText(error instanceof PublishingApiError ? error.payload : null, this.t, "publishing.unavailable"),
      true,
    );
  }

  private async run(action: string, postIndex?: number) {
    const session = this.session;
    if (!session || session.busy) return;
    const working = this.t("publishing.working");
    session.busy = true;
    this.view.controls(session);
    this.view.status(working);
    try {
      await this.execute(session, action, postIndex);
      if (this.session === session) this.view.clearStatus(working);
    } catch (error) {
      this.failure(session, error);
    } finally {
      if (this.session === session) {
        session.busy = false;
        this.view.controls(session);
      }
    }
  }

  private execute(session: PublishingSession, action: string, postIndex?: number) {
    switch (action) {
      case "prepare":
        return this.prepare(session);
      case "history":
        return this.loadVariant(session);
      case "proofread":
        return this.proofread(session);
      case "apply-suggestions":
        return this.applySuggestions(session);
      case "publish":
        if (session.detail)
          this.social.open(session.source.spaceId, session.detail.variant.id, session.detail.variant.title);
        return;
      case "review":
        return this.review(session);
      case "export-html":
      case "export-text":
      case "export-bundle":
        return this.exportVariant(session, action.slice(7) as VariantExport);
      case "copy":
      case "copy-post":
        return this.copy(session, action === "copy-post" ? postIndex : undefined);
    }
  }

  private async prepare(session: PublishingSession) {
    const { reference, format } = this.view.selectedTemplate();
    const template = session.templates.find((item) => templateReference(item) === reference);
    if (!template) throw new PublishingApiError(400, { messageId: "publishing.unknownTemplate" });
    const { id, revisionId } = session.source;
    const detail = await session.api.prepare(id, revisionId, format, template.id, template.version);
    if (this.session !== session) return;
    const summary = variantSummary(detail.variant);
    session.versions = [summary, ...session.versions.filter((item) => item.id !== summary.id)];
    this.present(session, detail);
  }

  private async loadVariant(session: PublishingSession) {
    const id = this.view.selectedVersion();
    if (id) this.present(session, await session.api.detail(id));
  }

  private async review(session: PublishingSession) {
    const detail = session.detail;
    if (detail)
      this.present(session, await session.api.review(detail.variant.id, detail.digest, this.view.acceptedIssues()));
  }

  private present(session: PublishingSession, detail: VariantDetail) {
    if (this.session !== session) return;
    session.detail = detail;
    this.view.showPreview(session, session.api.imageUrl);
  }

  private async proofread(session: PublishingSession) {
    if (session.richtext) throw new PublishingApiError(400, { messageId: "publishing.unsupportedMode" });
    const { id, revisionId } = session.source;
    const { suggestions } = await session.api.proofread(id, revisionId);
    if (this.session === session) this.view.showSuggestions(suggestions);
  }

  private async applySuggestions(session: PublishingSession) {
    const { id, revisionId, contentHash, revision } = session.source;
    const proposal = await session.api.apply(id, revisionId, this.view.selectedSuggestions());
    if (this.session === session)
      this.close({
        kind: "markdown-draft",
        base: { documentId: id, revisionId, sourceHash: contentHash, version: revision },
        content: proposal.content,
      });
  }

  private async exportVariant(session: PublishingSession, kind: VariantExport) {
    if (!session.detail) return;
    await downloadVariant(session.api.exportUrl(session.detail.variant.id, kind));
    if (this.session === session) this.view.status(this.t("publishing.exported"));
  }

  private async copy(session: PublishingSession, postIndex?: number) {
    const variant = session.detail?.variant;
    if (!variant) return;
    const post = postIndex === undefined ? undefined : variant.posts[postIndex];
    const text =
      post?.text || (variant.posts.length ? variant.posts.map((item) => item.text).join("\n\n") : variant.text);
    await copyVariant(text, post || variant.posts.length || variant.format === "plain" ? undefined : variant.html);
    if (this.session === session) this.view.status(this.t("publishing.copied"));
  }
}
