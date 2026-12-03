import { siteBuildApi } from "./api.js";

type ReadApi = Pick<
  typeof siteBuildApi,
  "availability" | "themes" | "configuration" | "nativeThemes" | "list" | "detail"
>;
type Metadata = {
  availability: Awaited<ReturnType<ReadApi["availability"]>>;
  themes: Awaited<ReturnType<ReadApi["themes"]>>;
  configuration: Awaited<ReturnType<ReadApi["configuration"]>>;
  native: Awaited<ReturnType<ReadApi["nativeThemes"]>>;
};

interface BuildWorkspaceReadPorts {
  api?: ReadApi;
  spaceId: string;
  projectId?: string;
  selected(): string;
  shouldPoll(): boolean;
  applyMetadata(value: Metadata): void;
  applyJobs(jobs: Awaited<ReturnType<ReadApi["list"]>>["builds"]): void;
  applyDetail(value: Awaited<ReturnType<ReadApi["detail"]>>): void;
  report(error: unknown): void;
}

/** One opening owns its request generations, selected build reads and polling. */
export function createBuildWorkspaceReads(ports: BuildWorkspaceReadPorts) {
  const { api = siteBuildApi, spaceId, projectId } = ports;
  let metadataRead = 0;
  let listRead = 0;
  let detailRead = 0;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function loadDetail() {
    const id = ports.selected();
    const version = ++detailRead;
    if (!id || disposed) return;
    const current = () => !disposed && detailRead === version && ports.selected() === id;
    try {
      const result = await api.detail(id);
      if (current()) ports.applyDetail(result);
    } catch (error) {
      if (current()) throw error;
    }
  }

  async function loadMetadata() {
    const version = ++metadataRead;
    const current = () => !disposed && metadataRead === version;
    try {
      const [availability, themes, configuration, native] = await Promise.all([
        api.availability(),
        api.themes(),
        api.configuration(spaceId, projectId),
        api.nativeThemes(),
      ]);
      if (!current()) return false;
      ports.applyMetadata({ availability, themes, configuration, native });
      return true;
    } catch (error) {
      if (current()) throw error;
      return false;
    }
  }

  async function refresh(capabilities = false) {
    if (disposed || (capabilities && !(await loadMetadata()))) return;
    const version = ++listRead;
    const current = () => !disposed && listRead === version;
    try {
      const result = await api.list(spaceId, projectId);
      if (!current()) return;
      ports.applyJobs(result.builds);
      await loadDetail();
    } catch (error) {
      if (current()) throw error;
    }
  }

  function poll() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (disposed) return;
      try {
        if (ports.shouldPoll()) await refresh();
      } catch (error) {
        if (!disposed) ports.report(error);
      } finally {
        if (!disposed) poll();
      }
    }, 2500);
  }

  return {
    loadDetail,
    refresh,
    poll,
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}

export type BuildWorkspaceMetadata = Metadata;
