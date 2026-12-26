import type { CreationAssetArtifact } from "../../../shared/creation/contracts.js";
import type { CreativeAsset, CreativeAssetPage } from "../../../shared/creative/assets.js";
import type { TemplateCatalogPage } from "../../../shared/templates/catalog.js";
import type { PortableTemplateManifest } from "../../../shared/templates/portable/contracts.js";
import type { DocumentLayoutTemplate, RichDocumentLayoutTemplate } from "../../../shared/templates/types/contracts.js";

type Panel<Context extends unknown[]> = {
  open(...context: Context): Promise<void>;
  close(): void;
};

export interface AuthoringProjectFrame {
  heading: string;
  body(actions: string, content: string): string;
}

export interface AuthoringAssetAccess {
  list(
    project: string,
    cursor: string | undefined,
    signal: AbortSignal,
    state: "saved" | "trashed",
    kind?: CreativeAsset["kind"],
  ): Promise<CreativeAssetPage>;
  capabilities(project: string, signal: AbortSignal): Promise<{ contribute: boolean; originals?: boolean }>;
  cover(asset: CreativeAsset): string;
  reader: {
    open(
      action: "read" | "import",
      project: string,
      asset: CreativeAsset | undefined,
      changed: () => Promise<void>,
    ): Promise<void>;
    follow(project: string, id: string, changed: () => Promise<void>, version: string): Promise<void>;
    close(): void;
  };
  covers: { render(host: HTMLElement): void; close(): void };
}

export interface AuthoringTemplateCatalog {
  list(search: string, cursor: string | null, signal?: AbortSignal): Promise<TemplateCatalogPage>;
  preview(
    reference: { id: string; version: string; digest: string },
    signal?: AbortSignal,
  ): Promise<{
    manifest: PortableTemplateManifest;
    model: DocumentLayoutTemplate | RichDocumentLayoutTemplate;
    preparePreview(): Promise<(host: HTMLElement) => void>;
  }>;
  errorPayload(error: unknown): unknown;
}

export interface AuthoringIntegrations {
  projectFrame(project: string): AuthoringProjectFrame;
  updateProjectHeading(host: HTMLElement, project: { name: string; canManageMembers?: boolean }): void;
  assets: AuthoringAssetAccess;
  inlineAsset: {
    readInline(
      asset: Pick<CreativeAsset, "project" | "id" | "title">,
      body: HTMLElement,
      title: HTMLElement,
      toolbar: HTMLElement,
      changed: () => Promise<void>,
      version?: string,
    ): Promise<CreativeAsset | undefined>;
    close(): void;
  };
  templates: AuthoringTemplateCatalog;
  creation: Panel<
    [
      {
        projectId: string;
        parentId: string | null;
        treeVersion(): number;
        locations: { id: string | null; label: string }[];
        history: boolean;
        open(documentId: string): Promise<void>;
        openArtifact(artifact: CreationAssetArtifact): Promise<void>;
        manual(parentId: string | null): Promise<void>;
      },
    ]
  >;
  knowledge: Panel<
    [
      {
        project: string;
        documents: { id: string; title: string }[];
        selected: string[];
      },
    ]
  >;
  knowledgeRecord(dismissed: () => void): Panel<[project: string, record: string]>;
}
