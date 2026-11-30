import { CLI_COMMANDS, CLI_MCP_COMMANDS, cliCommandAnnotations } from "../../../shared/cli/commands.js";
import { CliError, cliGrantAllowsProject, cliId, type CliGrant } from "../../../shared/cli/contracts.js";
import { CLI_UPLOADS, cliUploadCommands } from "../../../shared/cli/transfers.js";
import { cliCommandAllowed } from "../../../shared/cli/schema.js";
import type { ProductProject } from "../../../shared/data-contracts.js";
import type { HarnessCatalog } from "../../../shared/harness/contracts.js";
import type { CliContentCommands } from "../commands.js";

type ProjectRole = "reader" | "contributor";

export interface CliDiscovery {
  version: string;
  ready(): Promise<boolean>;
  requireOwner(owner: string): Promise<void>;
  projects(): Promise<readonly ProductProject[]>;
  revision?(): Promise<number>;
  project(id: string): Promise<ProductProject>;
  projectRoles(
    owner: string,
    projects: readonly ProductProject[],
  ): Promise<readonly { id: string; role: ProjectRole }[]>;
  runtimes(owner: string): Promise<HarnessCatalog>;
  mediaConfigured: boolean;
  artifactsConfigured?: boolean;
  transfersConfigured?: boolean;
}

const mcpCommands = new Set(CLI_MCP_COMMANDS.map((spec) => spec.id));

/** Discover and project only user-visible data. Transport clients never receive native paths or account profiles. */
export function cliDiscoveryCommands(
  options: CliDiscovery,
  domainCommands?: CliContentCommands["application"],
): NonNullable<CliContentCommands["application"]> {
  const handlers: NonNullable<CliContentCommands["application"]> = {
    ...domainCommands,
    "system.status": async (grant) => {
      await options.requireOwner(grant.owner);
      return { version: options.version, ready: await options.ready(), cliProtocol: 1 };
    },
    "system.capabilities": async (grant, args, signal) => {
      await options.requireOwner(grant.owner);
      const project = args.project === undefined ? null : cliId(args.project);
      if (project && !cliGrantAllowsProject(grant, project)) throw new CliError("forbidden", 403);
      let projectRole: ProjectRole | undefined;
      if (project && project !== "personal") {
        projectRole = (await options.projectRoles(grant.owner, [await options.project(project)]))[0]?.role;
        if (!projectRole) throw new CliError("notFound", 404);
      }
      const personal = (!project || project === "personal") && cliGrantAllowsProject(grant, "personal");
      const hasProject = project
        ? project !== "personal"
        : (
            await options.projectRoles(
              grant.owner,
              (await options.projects()).filter(({ id }) => cliGrantAllowsProject(grant, id)),
            )
          ).length > 0;
      const transfer = (
        id: string,
        capability: CliGrant["capabilities"][number],
        scope: "project" | "projectOrPersonal" | "personal",
        effect: "read" | "write",
        configured = options.transfersConfigured,
      ) => {
        const reason = !grant.capabilities.includes(capability)
          ? "capabilityRequired"
          : !(scope === "project" ? hasProject : scope === "personal" ? personal : hasProject || personal)
            ? "scopeUnavailable"
            : !configured
              ? "featureUnavailable"
              : null;
        return {
          id,
          scope: scope === "personal" ? "personal" : "project",
          effect,
          mcp: false,
          available: reason === null,
          reason,
        };
      };
      signal.throwIfAborted();
      return {
        version: options.version,
        cliProtocol: 1,
        project,
        projectScope: grant.projectScope ?? "selected",
        capabilities: grant.capabilities,
        commands: [
          ...CLI_COMMANDS.map((spec) => {
            const scope = "scope" in spec ? spec.scope : "personal" in spec ? "personal" : "project";
            const projectOnly =
              (spec.id.startsWith("memory.") && !spec.id.startsWith("memory.preferences.")) ||
              spec.id === "projects.read" ||
              spec.id.startsWith("workspace.");
            const permittedProject =
              scope === "personal" ? personal : scope !== "project" || hasProject || (!projectOnly && personal);
            const reason = !cliCommandAllowed(spec, {}, grant.capabilities)
              ? "capabilityRequired"
              : !permittedProject
                ? "scopeUnavailable"
                : "effect" in spec && spec.effect === "write" && scope === "project" && projectRole === "reader"
                  ? "scopeUnavailable"
                  : ("scope" in spec && !handlers[spec.id] && !spec.id.startsWith("system.clients.")) ||
                      (spec.id.startsWith("media.") && !options.mediaConfigured)
                    ? "featureUnavailable"
                    : null;
            return {
              id: spec.id,
              scope,
              mcp: mcpCommands.has(spec.id),
              available: reason === null,
              reason,
              effect: cliCommandAnnotations(spec).readOnlyHint ? "read" : "write",
            };
          }),
          transfer("artifacts.download", "content:read", "projectOrPersonal", "read", options.artifactsConfigured),
          transfer("workspace.files.download", "workspace:read", "project", "read"),
          transfer("skills.export", "skills:read", "personal", "read"),
          transfer("templates.export", "templates:read", "personal", "read"),
          ...Object.entries(cliUploadCommands).flatMap(([name, kind]) =>
            name === "sources ingest"
              ? []
              : [
                  transfer(
                    name.replaceAll(" ", "."),
                    CLI_UPLOADS[kind].capability,
                    CLI_UPLOADS[kind].scoped ? "projectOrPersonal" : "personal",
                    kind.endsWith("-review") ? "read" : "write",
                  ),
                ],
          ),
        ],
      };
    },
    "system.runtimes.list": async (grant) => {
      await options.requireOwner(grant.owner);
      const catalog = await options.runtimes(grant.owner);
      return {
        defaultRuntimeId: catalog.defaultRuntimeId || null,
        runtimes: catalog.runtimes.map(
          ({ id, name, kind, enabled, status, revision, defaultModel, defaultEffort, models, capabilities }) => ({
            id,
            name,
            kind,
            enabled,
            status,
            revision,
            defaultModel,
            defaultEffort,
            models,
            capabilities,
          }),
        ),
      };
    },
    "projects.list": async (grant, args, signal) => {
      await options.requireOwner(grant.owner);
      const offset = args.offset ?? 0;
      if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) throw new CliError("invalidInput");
      const candidates = (await options.projects()).filter(({ id }) => cliGrantAllowsProject(grant, id));
      const roles = new Map((await options.projectRoles(grant.owner, candidates)).map(({ id, role }) => [id, role]));
      signal.throwIfAborted();
      const projects = candidates.flatMap(({ id, name, code }) => {
        const role = roles.get(id);
        return role ? [{ id, name, code, role }] : [];
      });
      return {
        projects: projects.slice(offset, offset + 100),
        ...(options.revision ? { revision: await options.revision() } : {}),
        nextOffset: offset + 100 < projects.length ? offset + 100 : null,
        personal: cliGrantAllowsProject(grant, "personal"),
      };
    },
    "projects.read": async (grant, args, signal) => {
      await options.requireOwner(grant.owner);
      const id = cliId(args.project);
      if (id === "personal") throw new CliError("notFound", 404);
      const project = await options.project(id);
      const [entry] = await options.projectRoles(grant.owner, [project]);
      if (!entry) throw new CliError("notFound", 404);
      signal.throwIfAborted();
      return {
        ...(options.revision ? { revision: await options.revision() } : {}),
        project: {
          id,
          name: project.name,
          code: project.code,
          description: project.description,
          createdAt: project.createdAt,
          updatedAt: project.updatedAt,
          role: entry.role,
        },
      };
    },
  };
  return handlers;
}
