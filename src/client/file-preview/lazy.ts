import type { FilePreviewOptions, FilePreviewPort, FilePreviewTarget } from "../contracts/file-preview.js";

export function createFilePreview(options: FilePreviewOptions & { onError?: (error: unknown) => void } = {}) {
  let instance: FilePreviewPort | null = null;
  let loading: Promise<FilePreviewPort> | null = null;
  let version = 0;
  let pending = false;
  const load = () =>
    (loading ||= import("/file-preview.bundle.js")
      .then((module) => (instance = module.createFilePreview(options)))
      .catch((error: unknown) => {
        loading = null;
        throw error;
      }));
  return {
    get isOpen() {
      return pending || Boolean(instance?.isOpen);
    },
    async open(reference: FilePreviewTarget) {
      const current = ++version;
      pending = true;
      try {
        const viewer = instance || (await load());
        if (current === version) await viewer.open(reference);
      } catch (error) {
        if (current === version) options.onError?.(error);
      } finally {
        if (current === version) pending = false;
      }
    },
    close() {
      version++;
      pending = false;
      instance?.close();
    },
  };
}
