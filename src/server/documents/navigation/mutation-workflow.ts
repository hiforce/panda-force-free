import { randomUUID } from "node:crypto";
import type { DocumentSpace } from "../../../shared/documents/contracts.js";
import {
  documentSubtree,
  moveDocumentTree,
  type DocumentTreeMutation,
  type DocumentTreeTrashPage,
  type ProjectDocumentTree,
} from "../../../shared/documents/navigation.js";
import { insertTreeNodes, liftRemovedNodes } from "../../../shared/documents/navigation-structure.js";
import { planTreeRestore } from "../../../shared/documents/navigation-restoration.js";
import { DocumentError } from "../errors.js";
import { text } from "../validation.js";
import {
  activeTreeNode,
  activeTreeNodes,
  assertInsertion,
  creationValues,
  moveCommand,
  readNavigationTrashCursor,
  renameCommand,
  restoreCommand,
  trashCommand,
  type NavigationCommand,
  type NavigationOutcome,
} from "./command-policy.js";
import { navigationGuard, navigationInput } from "./validation.js";
import type {
  NavigationBootstrap,
  NavigationDocuments,
  NavigationLibrary,
  NavigationResult,
  NavigationStorageMode,
  NavigationStorageSession,
  StorageValue,
} from "./workflow-store.js";

type MutateTree = (space: DocumentSpace, tree: ProjectDocumentTree) => StorageValue<NavigationOutcome>;

function singleDocument(documentId: string): NavigationOutcome {
  return { documentId, affectedDocumentIds: [documentId], restoredToRoot: false };
}

/** Both backends use the same commands and the same durable receipt sequence. */
export class DocumentNavigationMutations<M extends NavigationStorageMode> {
  constructor(
    protected session: NavigationStorageSession<M>,
    protected library: NavigationLibrary<M>,
    protected documents: NavigationDocuments<M>,
    private bootstrap: NavigationBootstrap<M>,
  ) {}

  tree(projectId: string): NavigationResult<M, ProjectDocumentTree> {
    return this.session.run(() => {
      projectId = text(projectId, 128);
      return this.bootstrap.withReconciledTree<ProjectDocumentTree>(projectId, (space) =>
        space ? this.snapshot(projectId, space.id) : { projectId, version: 0, nodes: [] },
      );
    });
  }

  trashPage(projectId: string, cursor?: string): NavigationResult<M, DocumentTreeTrashPage> {
    return this.session.run(() => {
      projectId = text(projectId, 128);
      const after = readNavigationTrashCursor(cursor);
      return this.bootstrap.withReconciledTree<DocumentTreeTrashPage>(projectId, (space) =>
        space ? this.session.repository.trashPage(space.id, after) : { documents: [], nextCursor: null },
      );
    });
  }

  trashList(projectId: string): NavigationResult<M, DocumentTreeTrashPage["documents"]> {
    return this.session.run(() => this.session.step(this.trashPage(projectId), (current) => current.documents));
  }

  create(owner: string, value: unknown): NavigationResult<M, DocumentTreeMutation> {
    return this.session.run(() => this.createDocument(owner, value));
  }

  protected createDocument(
    owner: string,
    value: unknown,
    source?: string,
    minimum?: number,
  ): NavigationResult<M, DocumentTreeMutation> {
    const command = navigationInput(value, ["parentId", "title", "locale", "body"]);
    const versioned =
      minimum === undefined
        ? command
        : this.session.step(this.tree(command.projectId), ({ version }) => {
            if (version < minimum) throw new DocumentError("navigationConflict", 409);
            return { ...command, version };
          });
    return this.session.run(() =>
      this.session.step(versioned, (ready) => this.insertDocument(ready, owner, source, minimum)),
    );
  }

  private insertDocument(command: NavigationCommand, owner: string, source?: string, minimum?: number) {
    const { body, parentId, title, locale, actor, request } = creationValues(command, owner, source, minimum);
    const space = this.session.step(this.library.get(command.projectId), (current) => {
      if (current) return;
      if (command.version !== 0) throw new DocumentError("navigationConflict", 409);
      if (parentId !== null) throw new DocumentError("notFound", 404);
      return this.library.ensure(command.projectId, locale);
    });
    return this.session.step(space, () =>
      this.apply(actor, command, request, (space, tree) => {
        assertInsertion(tree, parentId);
        const created = this.documents.createDocument({
          spaceId: space.id,
          path: randomUUID() + ".md",
          title,
          locale,
          body,
        });
        return this.session.step(created, ({ document }) => {
          const placement = {
            documentId: document.id,
            parentId,
            position: tree.nodes.filter((node) => node.parentId === parentId).length,
          };
          const next = insertTreeNodes(tree.nodes, [placement]);
          const repo = this.session.repository;
          return this.session.step(repo.insert(space.id, placement), () =>
            this.session.step(repo.replace(space.id, next), () => singleDocument(document.id)),
          );
        });
      }),
    );
  }

  move(owner: string, value: unknown): NavigationResult<M, DocumentTreeMutation> {
    return this.session.run(() => {
      const { command, documentId, target, request } = moveCommand(value);
      return this.apply(owner, command, request, (space, tree) =>
        this.session.step(
          this.session.repository.replace(space.id, moveDocumentTree(tree.nodes, documentId, target)),
          () => ({
            documentId,
            affectedDocumentIds: documentSubtree(tree.nodes, documentId),
            restoredToRoot: false,
          }),
        ),
      );
    });
  }

  rename(owner: string, value: unknown): NavigationResult<M, DocumentTreeMutation> {
    return this.session.run(() => {
      const { command, documentId, title, revision, request } = renameCommand(value);
      return this.apply(owner, command, request, (_space, tree) => {
        activeTreeNode(tree, documentId);
        return this.session.step(this.documents.renameDocument(documentId, title, revision), () =>
          singleDocument(documentId),
        );
      });
    });
  }

  trash(owner: string, value: unknown): NavigationResult<M, DocumentTreeMutation> {
    return this.session.run(() => {
      const { command, documentId, revision, request } = trashCommand(value);
      return this.apply(owner, command, request, (space, tree) => {
        const document = activeTreeNode(tree, documentId).document;
        if (document.revision !== revision) throw new DocumentError("conflict", 409);
        const affectedDocumentIds = documentSubtree(tree.nodes, documentId);
        const repo = this.session.repository;
        return this.session.step(repo.retire(space.id, affectedDocumentIds, command.id), () =>
          this.session.step(repo.replace(space.id, liftRemovedNodes(tree.nodes, new Set(affectedDocumentIds))), () => ({
            documentId,
            affectedDocumentIds,
            restoredToRoot: false,
          })),
        );
      });
    });
  }

  restore(owner: string, value: unknown): NavigationResult<M, DocumentTreeMutation> {
    return this.session.run(() => {
      const { command, documentId, toRoot, request } = restoreCommand(value);
      return this.apply(owner, command, request, (space, tree) => {
        const { documents } = this.documents;
        return this.session.step(documents.record(documentId), (row) => {
          if (row.spaceId !== space.id) throw new DocumentError("notFound", 404);
          return this.session.step(documents.isTrashed(documentId), (trashed) => {
            if (!trashed) throw new DocumentError("notFound", 404);
            return this.restorePlacement(space.id, tree, documentId, toRoot);
          });
        });
      });
    });
  }

  private restorePlacement(spaceId: string, tree: ProjectDocumentTree, documentId: string, toRoot: boolean) {
    const repo = this.session.repository;
    const tombstones = this.session.step(repo.tombstone(spaceId, documentId), (target) =>
      target ? repo.tombstones(spaceId, target.operationId) : [],
    );
    return this.session.step(tombstones, (available) => {
      const plan = planTreeRestore(tree.nodes, available, documentId, toRoot);
      return this.session.step(repo.revive(plan.selected), () =>
        this.session.step(
          this.session.sequence(plan.additions, (node) => repo.insert(spaceId, node)),
          () =>
            this.session.step(repo.replace(spaceId, plan.next), () => ({
              documentId,
              affectedDocumentIds: plan.selected,
              restoredToRoot: plan.restoredToRoot,
            })),
        ),
      );
    });
  }

  private snapshot(projectId: string, spaceId: string): StorageValue<ProjectDocumentTree> {
    const repo = this.session.repository;
    return this.session.step(repo.rows(spaceId), (rows) => {
      const nodes = activeTreeNodes(rows);
      return this.session.step(repo.version(spaceId), (version) => ({ projectId, version: version!, nodes }));
    });
  }

  private apply(owner: string, command: NavigationCommand, request: string, mutate: MutateTree) {
    const actor = text(owner, 200);
    return navigationGuard(() =>
      this.session.transaction(() =>
        this.session.step(this.bootstrap.ensure(command.projectId), (space) => {
          if (!space) throw new DocumentError("notFound", 404);
          return this.applyToSpace(space, actor, command, request, mutate);
        }),
      ),
    );
  }

  private applyToSpace(
    space: DocumentSpace,
    owner: string,
    command: NavigationCommand,
    request: string,
    mutate: MutateTree,
  ) {
    const repo = this.session.repository;
    return this.session.step(repo.receipt(space.id, owner, command.id, request), (prior) =>
      this.session.step(this.snapshot(command.projectId, space.id), (tree) => {
        if (prior) return { tree, operation: prior };
        if (tree.version !== command.version) throw new DocumentError("navigationConflict", 409);
        return this.session.step(mutate(space, tree), (outcome) => {
          const operation = { id: command.id, ...outcome, treeVersion: tree.version + 1 };
          return this.session.step(repo.bump(space.id, tree.version), () =>
            this.session.step(
              repo.recordOperation(space.id, owner, command.id, request, outcome.documentId, operation),
              () =>
                this.session.step(this.snapshot(command.projectId, space.id), (saved) => ({ tree: saved, operation })),
            ),
          );
        });
      }),
    );
  }
}
