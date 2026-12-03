import type { RouteContext } from "../../http/router.js";
import type { ConversationPrincipal } from "../../conversation-history/memory.js";
import type { MemoryArchiveAuthorize } from "../portability.js";
import type { RemoteMemoryPackages } from "../pmf-remote.js";
import type { MemoryMaterialStore } from "../materials.js";
import type { MemoryMaterialPreviews } from "./material-previews.js";
import type { MemoryNativeCopies } from "../native-copies.js";
import type { ProjectMemory } from "../service.js";

export interface MemoryProjectRoutesOptions {
  memory: ProjectMemory;
  principal(context: RouteContext): ConversationPrincipal;
  authorize: MemoryArchiveAuthorize;
  remotePackages?: RemoteMemoryPackages;
  materials?: MemoryMaterialStore;
  previews?: MemoryMaterialPreviews;
  copies?: MemoryNativeCopies;
}

export interface MemoryProjectRequest {
  context: RouteContext;
  principal: ConversationPrincipal;
  projectId: string;
  action: string;
  id?: string;
}
