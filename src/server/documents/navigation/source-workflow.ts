import type { RichDocumentBody } from "../../../shared/documents/rich-body.js";
import type { DocumentDetail, DocumentSpace } from "../../../shared/documents/contracts.js";
import type { DocumentTreeReceipt, ProjectDocumentTree } from "../../../shared/documents/navigation.js";
import type { DocumentCreationSource } from "../creation-port.js";
import { DocumentError } from "../errors.js";
import { text } from "../validation.js";
import { activeTreeNode, sourceCreationCommand } from "./command-policy.js";
import { DocumentNavigationMutations } from "./mutation-workflow.js";
import {
  finishSourceNavigation,
  sourceRevisionChange,
  sourceRevisionInput,
  sourceRevisionReceipt,
  sourceRevisionValues,
} from "./revision-source.js";
import type { NavigationStorageMode } from "./workflow-store.js";

type SourceAuthorization = () => void | Promise<void>;
type SourceRevisionInput = ReturnType<typeof sourceRevisionInput>;

/** Source preparation runs between receipt checking and the final native transaction. */
export class DocumentNavigationWorkflows<M extends NavigationStorageMode> extends DocumentNavigationMutations<M> {
  createFromSource(owner: string, value: unknown, source: DocumentCreationSource, authorize?: SourceAuthorization) {
    return this.sourceDocument(owner, value, source, false, authorize);
  }

  appendFromSource(owner: string, value: unknown, source: DocumentCreationSource, authorize?: SourceAuthorization) {
    return this.sourceDocument(owner, value, source, true, authorize);
  }

  async currentFromSource(projectId: string, documentId: string) {
    activeTreeNode(await this.tree(projectId), documentId);
    return this.documents.detail(documentId);
  }

  async reviseFromSource(
    owner: string,
    value: unknown,
    source: DocumentCreationSource,
    authorize?: SourceAuthorization,
  ) {
    const input = sourceRevisionInput(value, source.identity);
    const actor = text(owner, 200);
    await authorize?.();
    const replay = this.readSourceReplay(input.projectId, () => actor, input.id, input.request, sourceRevisionReceipt);
    const prior = await replay;
    return finishSourceNavigation(prior, source, authorize, (body) =>
      this.session.transaction(() =>
        this.session.step(this.library.get(input.projectId), (space) => {
          if (!space) throw new DocumentError("notFound", 404);
          return this.reviseInSpace(space, actor, input, body);
        }),
      ),
    );
  }

  private reviseInSpace(space: DocumentSpace, actor: string, input: SourceRevisionInput, body: RichDocumentBody) {
    const repo = this.session.repository;
    return this.session.step(repo.receipt(space.id, actor, input.id, input.request), (previous) =>
      this.session.step(this.tree(input.projectId), (tree) => {
        if (previous) return { tree, operation: sourceRevisionReceipt(previous) };
        return this.session.step(this.documents.detail(input.base.documentId), (current) =>
          this.writeSourceRevision(space.id, actor, input, body, tree, current),
        );
      }),
    );
  }

  private writeSourceRevision(
    spaceId: string,
    actor: string,
    input: SourceRevisionInput,
    body: RichDocumentBody,
    tree: ProjectDocumentTree,
    current: DocumentDetail,
  ) {
    const repo = this.session.repository;
    const values = sourceRevisionValues(spaceId, tree, current, input.base, body);
    return this.session.step(this.documents.saveDocument(input.base.documentId, values), (saved) =>
      this.session.step(repo.bump(spaceId, tree.version), () => {
        const operation = sourceRevisionChange(input.id, input.base.documentId, tree.version, saved);
        return this.session.step(
          repo.recordOperation(spaceId, actor, input.id, input.request, input.base.documentId, operation),
          () => this.session.step(this.tree(input.projectId), (after) => ({ tree: after, operation })),
        );
      }),
    );
  }

  private async sourceDocument(
    owner: string,
    value: unknown,
    source: DocumentCreationSource,
    append: boolean,
    authorize?: SourceAuthorization,
  ) {
    await authorize?.();
    const { command, fields, minimum, request, source: identity } = sourceCreationCommand(value, source, append);
    const replay = this.readSourceReplay(
      command.projectId,
      () => text(owner, 200),
      command.id,
      request,
      (row) => row,
    );
    const prior = await replay;
    return finishSourceNavigation(prior, source, authorize, (body) =>
      this.session.transaction(() => this.createDocument(owner, { ...fields, body }, identity, minimum)),
    );
  }

  private readSourceReplay<R extends DocumentTreeReceipt>(
    projectId: string,
    owner: () => string,
    id: string,
    request: string,
    decode: (row: DocumentTreeReceipt) => R,
  ) {
    return this.session.transaction(() =>
      this.session.step(this.library.get(projectId), (space) => {
        if (!space) return null;
        return this.session.step(this.session.repository.receipt(space.id, owner(), id, request), (prior) =>
          prior ? this.session.step(this.tree(projectId), (tree) => ({ tree, operation: decode(prior) })) : null,
        );
      }),
    );
  }
}
