import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  normalizeProjectVisibilityKey,
  projectVisibilityState,
  type ProjectVisibility,
} from "../../shared/project-visibility.js";
import { errorCode } from "../../shared/errors.js";

export class ProjectVisibilityStore {
  private revision = 0;
  private hiddenProjects: ProjectVisibility["hiddenProjects"] = {};

  constructor(
    readonly path: string,
    readonly home: string,
  ) {
    let source: string;
    try {
      source = readFileSync(path, "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return;
      throw error;
    }
    const value: unknown = JSON.parse(source);
    ({ revision: this.revision, hiddenProjects: this.hiddenProjects } = projectVisibilityState(value, {
      allowExtensions: true,
    }));
  }

  snapshot(): ProjectVisibility {
    return { revision: this.revision, hiddenProjects: structuredClone(this.hiddenProjects) };
  }

  setHidden(path: unknown, hidden: unknown, expectedHiddenAt?: unknown) {
    const key = normalizeProjectVisibilityKey(path, this.home);
    if (!key || typeof hidden !== "boolean") throw new Error("Invalid project visibility request");
    if (
      expectedHiddenAt !== undefined &&
      (typeof expectedHiddenAt !== "number" || !Number.isSafeInteger(expectedHiddenAt) || expectedHiddenAt <= 0)
    )
      throw new Error("Invalid hidden project version");
    const current = this.hiddenProjects[key];
    // An old Undo button must not undo a later hide from another browser.
    if (expectedHiddenAt !== undefined && current?.hiddenAt !== expectedHiddenAt) return false;
    if (Boolean(current) === hidden) return false;
    const revision = Math.max(Date.now(), this.revision + 1);
    if (!Number.isSafeInteger(revision)) throw new Error("Invalid project visibility store");
    const hiddenProjects = { ...this.hiddenProjects };
    if (hidden) hiddenProjects[key] = { hiddenAt: revision };
    else delete hiddenProjects[key];
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const temporary = `${this.path}.${process.pid}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify({ revision, hiddenProjects }) + "\n", { mode: 0o600, flag: "wx" });
      renameSync(temporary, this.path);
    } finally {
      rmSync(temporary, { force: true });
    }
    this.revision = revision;
    this.hiddenProjects = hiddenProjects;
    return true;
  }
}
