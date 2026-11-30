import { setTimeout as delay } from "node:timers/promises";
import type { CliGrant } from "../../../shared/cli/contracts.js";
import { CliError, cliId, cliText } from "../../../shared/cli/contracts.js";
import type { CreationService } from "../../creation/service.js";
import type { KnowledgeTasks } from "../../knowledge/tasks/service.js";
import type { CliContentCommands } from "../commands.js";
import { publicArtifact } from "./library.js";

type JobKind = "creation" | "knowledge";
const kinds = ["creation", "knowledge"] as const;
const settled = new Set(["succeeded", "replied", "failed", "cancelled", "completed", "stale", "waiting", "review"]);

export function cliJobCommands(options: {
  authorize(owner: string, project: string): Promise<void>;
  creations(owner: string, project: string): Promise<Pick<CreationService, "list" | "detail"> | undefined>;
  knowledge: Pick<KnowledgeTasks, "history" | "status">;
}): NonNullable<CliContentCommands["application"]> {
  async function context(grant: CliGrant, args: Record<string, unknown>, signal: AbortSignal) {
    const project = cliId(args.project);
    const kind = kinds.find((value) => value === args.kind);
    if (!kind) throw new CliError("invalidInput");
    if (!grant.capabilities.includes(kind === "creation" ? "creations:read" : "knowledge:read"))
      throw new CliError("forbidden", 403);
    await options.authorize(grant.owner, project);
    signal.throwIfAborted();
    return { owner: grant.owner, project, kind };
  }
  async function creations(owner: string, project: string) {
    const service = await options.creations(owner, project);
    if (!service) throw new CliError("notReady", 409);
    return service;
  }
  async function read(owner: string, project: string, kind: JobKind, id: string) {
    if (kind === "creation") {
      const task = await (await creations(owner, project)).detail(owner, id, false, project);
      return {
        job: {
          id,
          kind,
          project,
          state: task.state,
          generation: task.generation,
          updatedAt: task.updatedAt,
          failure: task.failure,
          actionRequired: task.question !== null,
        },
        artifact: publicArtifact(task.artifact, project),
      };
    }
    const task = await options.knowledge.status(owner, id);
    if (task.project !== project) throw new CliError("notFound", 404);
    return {
      job: {
        id,
        kind,
        project,
        state: task.state,
        generation: task.generation,
        updatedAt: task.updatedAt,
        failure: task.failure,
        actionRequired: task.state === "waiting" || task.state === "review",
      },
      artifact: task.result ? { kind: "knowledge" as const, projectId: project, ...task.result } : null,
    };
  }
  return {
    "jobs.list": async (grant, args, signal) => {
      const { owner, project, kind } = await context(grant, args, signal);
      const state = args.state === undefined ? undefined : cliText(args.state, 30);
      const cursor = args.cursor === undefined ? undefined : cliText(args.cursor, 4096);
      if (kind === "creation" && cursor !== undefined) throw new CliError("invalidInput");
      const page =
        kind === "knowledge"
          ? await options.knowledge.history(owner, project, cursor)
          : { tasks: await (await creations(owner, project)).list(owner, project), nextCursor: null };
      return {
        jobs: page.tasks
          .filter((row) => state === undefined || row.state === state)
          .map(({ id, state, generation, updatedAt, failure }) => ({
            id,
            kind,
            project,
            state,
            generation,
            updatedAt,
            failure,
          })),
        nextCursor: page.nextCursor,
      };
    },
    "jobs.status": async (grant, args, signal) => {
      const { owner, project, kind } = await context(grant, args, signal);
      return { job: (await read(owner, project, kind, cliId(args.id))).job };
    },
    "jobs.artifacts": async (grant, args, signal) => {
      const { owner, project, kind } = await context(grant, args, signal);
      const { job, artifact } = await read(owner, project, kind, cliId(args.id));
      return { job, artifacts: artifact ? [artifact] : [] };
    },
    "jobs.wait": async (grant, args, signal) => {
      const seconds = args.seconds ?? 15;
      if (typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds < 1 || seconds > 25)
        throw new CliError("invalidInput");
      const { owner, project, kind } = await context(grant, args, signal);
      const id = cliId(args.id),
        deadline = performance.now() + seconds * 1000;
      while (true) {
        signal.throwIfAborted();
        const { job } = await read(owner, project, kind, id);
        if (settled.has(job.state) || job.actionRequired) return { job, waitTimedOut: false };
        const remaining = deadline - performance.now();
        if (remaining <= 0) return { job, waitTimedOut: true };
        await delay(Math.min(1000, remaining), undefined, { signal });
      }
    },
  };
}
