import type { FileDocumentOptions } from "../../documents/files/application.js";
import type { ContentAccessAction } from "../contracts.js";

/** Cached application adapters retain no authority; each operation rechecks membership under the project's file lease. */
export function scopedFileDocuments<Application>(
  create: (options: FileDocumentOptions) => Application,
  options: Omit<FileDocumentOptions, "requireProject" | "principal" | "authorizeUnderLease">,
  authorize: (owner: string, project: string, action: ContentAccessAction) => void | Promise<void>,
) {
  const cache = new Map<string, Application>();
  return (owner: string, action: ContentAccessAction = "read") => {
    const key = owner + ":" + action;
    let application = cache.get(key);
    if (!application) {
      application = create({
        ...options,
        principal: () => owner,
        requireProject: (project) => authorize(owner, project, action),
        authorizeUnderLease: (project) => authorize(owner, project, action),
      });
      cache.set(key, application);
    } else {
      cache.delete(key);
      cache.set(key, application);
    }
    while (cache.size > 128) cache.delete(cache.keys().next().value!);
    return application;
  };
}
