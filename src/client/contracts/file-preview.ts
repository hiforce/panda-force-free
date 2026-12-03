import type { Translate } from "../../shared/i18n/messages.js";

export interface FilePreviewTarget {
  path: string;
  cwd?: string;
  lineStart?: number | null;
  lineEnd?: number | null;
  gitStatus?: { repoPath?: string } | null;
}

export interface FilePreviewOptions {
  t?: Translate;
  onBackToFiles?: () => void;
  getAttachmentUrlPrefix?: () => string | undefined;
}

export type TextPreviewTarget = Required<FilePreviewTarget>;

export interface FilePreviewPort {
  readonly isOpen: boolean;
  open(reference: FilePreviewTarget): Promise<void>;
  close(): void;
}
