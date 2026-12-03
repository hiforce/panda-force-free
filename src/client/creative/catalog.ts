import type { CreativeAsset, CreativeAssetPage } from "../../shared/creative/assets.js";
import { creativeKindMessages } from "../../shared/creative/file-types.js";
import type { ProjectDocumentTree } from "../../shared/documents/navigation.js";
import { documentTreeApi } from "../documents/authoring/tree-api.js";
import { creativeAssetsApi } from "./assets-api.js";
import type { ProjectReadAhead } from "./read-ahead.js";

type CatalogQuery = {
  project: string;
  state: "saved" | "trashed";
  kind?: CreativeAsset["kind"];
};
type CatalogRequest = CatalogQuery & { controller: AbortController };
type CatalogEvent = "loading" | "loaded" | "pageFailed";
export type CreativeCatalogState = {
  tree: ProjectDocumentTree;
  documents: "loading" | "ready" | "failed" | "excluded";
  assets: readonly CreativeAsset[];
  assetsLoaded: boolean;
  cursor: string | null;
  capabilities: { contribute: boolean; originals?: boolean } | null;
  failed: boolean;
  limit: number;
  paging: boolean;
};

const pageSize = 24;
const initialState = (projectId: string): CreativeCatalogState => ({
  tree: { projectId, version: 0, nodes: [] },
  documents: "loading",
  assets: [],
  assetsLoaded: false,
  cursor: null,
  capabilities: null,
  failed: false,
  limit: pageSize,
  paging: false,
});

function assetPage(response: CreativeAssetPage) {
  if (
    !Array.isArray(response?.assets) ||
    (response.nextCursor !== null && typeof response.nextCursor !== "string") ||
    response.assets.some(
      (asset) =>
        !asset ||
        typeof asset.id !== "string" ||
        typeof asset.title !== "string" ||
        typeof asset.source?.name !== "string" ||
        !Object.hasOwn(creativeKindMessages, asset.kind) ||
        !Number.isFinite(new Date(asset.updatedAt).getTime()),
    )
  )
    throw new TypeError("Invalid creative asset page");
  return response;
}

export class CreativeCatalog {
  private request: CatalogRequest | null = null;
  private state = initialState("personal");

  constructor(
    private readonly changed: (event?: CatalogEvent) => void,
    private readonly readAhead?: ProjectReadAhead,
  ) {}

  get snapshot(): Readonly<CreativeCatalogState> {
    return this.state;
  }

  reset(project: string) {
    this.close();
    this.state = initialState(project);
  }

  resetLimit() {
    this.state = { ...this.state, limit: pageSize };
  }

  close() {
    this.request?.controller.abort();
    this.request = null;
  }

  async refresh(query: CatalogQuery) {
    this.close();
    const { project, state, kind } = query;
    const skipTree = state === "trashed" || Boolean(kind);
    if (skipTree) this.readAhead?.cancel();
    const prepared = skipTree ? null : this.readAhead?.take(project);
    const request = (this.request = { ...query, controller: prepared?.controller ?? new AbortController() });
    const signal = request.controller.signal;
    this.update(
      {
        documents: skipTree ? "excluded" : "loading",
        assets: [],
        assetsLoaded: false,
        capabilities: null,
        cursor: null,
        failed: false,
        paging: false,
      },
      "loading",
    );
    await Promise.all([
      skipTree
        ? undefined
        : this.load(
            request,
            prepared?.tree ?? documentTreeApi.read(project, signal),
            (tree) => {
              if (!Array.isArray(tree?.nodes)) throw new TypeError("Invalid document tree");
              return { tree, documents: "ready" };
            },
            { documents: "failed" },
          ),
      this.load(
        request,
        prepared?.assets ?? creativeAssetsApi.list(project, undefined, signal, state, kind),
        (value) => {
          const page = assetPage(value);
          return { assets: page.assets, cursor: page.nextCursor, assetsLoaded: true };
        },
        { assetsLoaded: true },
      ),
      this.load(request, prepared?.capabilities ?? creativeAssetsApi.capabilities(project, signal), (capabilities) => {
        if (typeof capabilities?.contribute !== "boolean") throw new TypeError("Invalid catalog capabilities");
        return { capabilities };
      }),
    ]);
    if (this.isCurrent(request)) this.changed("loaded");
  }

  async more() {
    const { cursor, limit, paging } = this.state;
    const request = this.request;
    if (paging || !request) return;
    this.update({ limit: limit + pageSize, paging: Boolean(cursor) });
    if (!cursor) return;
    const { project, state, kind, controller } = request;
    const result = await creativeAssetsApi
      .list(project, cursor, controller.signal, state, kind)
      .then(assetPage)
      .catch(() => null);
    if (!this.isCurrent(request)) return;
    if (!result) {
      this.update({ failed: true, paging: false }, "pageFailed");
      return;
    }
    const assets = [...new Map([...this.state.assets, ...result.assets].map((asset) => [asset.id, asset])).values()];
    this.update({ assets, cursor: result.nextCursor, paging: false });
  }

  private async load<T>(
    request: CatalogRequest,
    response: Promise<T>,
    loaded: (value: T) => Partial<CreativeCatalogState>,
    failure: Partial<CreativeCatalogState> = {},
  ) {
    let patch: Partial<CreativeCatalogState>;
    try {
      const value = await response;
      if (!this.isCurrent(request)) return;
      patch = loaded(value);
    } catch {
      if (this.isCurrent(request)) this.update({ ...failure, failed: true });
      return;
    }
    this.update(patch);
  }

  private isCurrent(request: CatalogRequest) {
    return this.request === request && !request.controller.signal.aborted;
  }

  private update(patch: Partial<CreativeCatalogState>, event?: CatalogEvent) {
    this.state = { ...this.state, ...patch };
    this.changed(event);
  }
}
