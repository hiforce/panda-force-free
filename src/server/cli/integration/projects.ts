import { CliError, cliGrantAllowsProject, cliId, cliObject, cliText } from "../../../shared/cli/contracts.js";
import type { ProductProject } from "../../../shared/data-contracts.js";
import type { ProjectSnapshot } from "../../../shared/engine/types.js";
import { validSessionReference } from "../../../shared/engine/session-reference.js";
import type { CliContentCommands } from "../commands.js";

function projectView({ id, code, name, description, createdAt, updatedAt }: ProductProject) {
  return { id, code, name, description, createdAt, updatedAt };
}
function revision(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new CliError("invalidInput");
  return value;
}

export function cliProjectCommands(options: {
  authorize(owner: string, project: string): Promise<void>;
  administrator(owner: string): Promise<void>;
  create(
    owner: string,
    value: Record<string, unknown>,
    revision: number,
    operationId: string,
  ): Promise<ProjectSnapshot>;
  update(value: Record<string, unknown>, revision: number): Promise<ProjectSnapshot>;
  project(id: string): Promise<ProductProject>;
  setMember(
    owner: string,
    project: string,
    member: string,
    role: "reader" | "contributor" | "blocked",
    revision: number,
  ): Promise<unknown>;
  membership(id: string): Promise<string | null | undefined>;
  sessionProject(owner: string, id: string): Promise<string | null>;
  assign(owner: string, project: string, id: string, revision: number): Promise<ProjectSnapshot>;
  detach(owner: string, project: string, id: string, revision: number): Promise<ProjectSnapshot>;
  changed(snapshot: ProjectSnapshot): void;
}): NonNullable<CliContentCommands["application"]> {
  const members =
    (revoke: boolean): NonNullable<CliContentCommands["application"]>["projects.members.grant"] =>
    async ({ owner }, args, signal) => {
      await options.administrator(owner);
      const project = cliId(args.project);
      await options.authorize(owner, project);
      const role = revoke ? "blocked" : args.role;
      if (role !== "reader" && role !== "contributor" && role !== "blocked") throw new CliError("invalidInput");
      if (!revoke && role === "blocked") throw new CliError("invalidInput");
      const member = cliId(args.member);
      const currentRevision = revision(args.revision);
      signal.throwIfAborted();
      const result = await options.setMember(owner, project, member, role, currentRevision);
      return { member, role, project, result };
    };
  return {
    "projects.create": async (grant, args, signal) => {
      if (grant.projectScope !== "allAccessible") throw new CliError("forbidden", 403);
      await options.administrator(grant.owner);
      const input = cliObject(args.payload, ["name", "code", "description"]);
      signal.throwIfAborted();
      const snapshot = await options.create(grant.owner, input, revision(args.revision), cliId(args.requestId));
      const project = snapshot.projects.find(
        (row) => row.code.toLowerCase() === cliText(input.code, 128).trim().toLowerCase(),
      );
      options.changed(snapshot);
      if (!project) throw new CliError("unavailable", 503);
      return { project: projectView(project), revision: snapshot.revision };
    },
    "projects.update": async ({ owner }, args, signal) => {
      const project = await options.project(cliId(args.project));
      await options.authorize(owner, project.id);
      const input = cliObject(args.payload, ["name", "code", "description"]);
      signal.throwIfAborted();
      const snapshot = await options.update(
        { name: project.name, code: project.code, description: project.description, ...input, id: project.id },
        revision(args.revision),
      );
      options.changed(snapshot);
      const updated = snapshot.projects.find((row) => row.id === project.id);
      if (!updated) throw new CliError("notFound", 404);
      return { project: projectView(updated), revision: snapshot.revision };
    },
    "projects.members.grant": members(false),
    "projects.members.revoke": members(true),
    "projects.sessions.attach": async (grant, args, signal) => {
      const project = cliId(args.project),
        id = args.id;
      if (!validSessionReference(id) || project === "personal") throw new CliError("invalidInput");
      await options.authorize(grant.owner, project);
      const source = (await options.membership(id)) ?? (await options.sessionProject(grant.owner, id)) ?? "personal";
      if (!cliGrantAllowsProject(grant, source)) throw new CliError("forbidden", 403);
      await options.authorize(grant.owner, source);
      signal.throwIfAborted();
      const snapshot = await options.assign(grant.owner, project, id, revision(args.revision));
      options.changed(snapshot);
      return { sessionId: id, project, revision: snapshot.revision };
    },
    "projects.sessions.detach": async (grant, args, signal) => {
      const project = cliId(args.project),
        id = args.id;
      if (!validSessionReference(id) || project === "personal") throw new CliError("invalidInput");
      if (!cliGrantAllowsProject(grant, "personal")) throw new CliError("forbidden", 403);
      await options.authorize(grant.owner, project);
      await options.authorize(grant.owner, "personal");
      const source = (await options.membership(id)) ?? (await options.sessionProject(grant.owner, id));
      if (source !== project) throw new CliError("notFound", 404);
      signal.throwIfAborted();
      const snapshot = await options.detach(grant.owner, project, id, revision(args.revision));
      options.changed(snapshot);
      return { sessionId: id, project: null, revision: snapshot.revision };
    },
  };
}
