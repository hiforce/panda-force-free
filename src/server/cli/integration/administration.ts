import { CliError, cliId, cliObject } from "../../../shared/cli/contracts.js";
import type { DatabaseOverview } from "../../../shared/database/contracts.js";
import type { HarnessCatalog } from "../../../shared/harness/contracts.js";
import type { OriginalStorageSettings } from "../../../shared/storage/contracts.js";
import type { LocalAccounts } from "../../auth/users/service.js";
import type { CliApplicationHandler, CliContentCommands } from "../commands.js";

export function cliAdministrationCommands(options: {
  administrator(owner: string): Promise<void>;
  probe(owner: string, id: string): Promise<HarnessCatalog>;
  storage(): Promise<OriginalStorageSettings>;
  database(): Promise<DatabaseOverview>;
  users?: Pick<LocalAccounts, "list">;
  invite?: (input: Record<string, unknown>, locale: string) => Promise<unknown>;
  runtimeEnabled(owner: string, id: string, revision: number, enabled: boolean): Promise<HarnessCatalog>;
}): NonNullable<CliContentCommands["application"]> {
  const protect =
    (run: (owner: string, args: Record<string, unknown>) => Promise<unknown>): CliApplicationHandler =>
    async ({ owner }, args, signal) => {
      await options.administrator(owner);
      signal.throwIfAborted();
      return run(owner, args);
    };
  const setEnabled = (enabled: boolean) =>
    protect(async (owner, args) => {
      const id = cliId(args.runtime),
        revision = args.revision;
      if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0)
        throw new CliError("invalidInput");
      const { runtimes } = await options.runtimeEnabled(owner, id, revision, enabled);
      const runtime = runtimes.find((row) => row.id === id);
      if (!runtime) throw new CliError("notFound", 404);
      return {
        runtime: {
          id,
          name: runtime.name,
          enabled: runtime.enabled,
          revision: runtime.revision,
          status: runtime.status,
        },
      };
    });
  return {
    "system.runtimes.enable": setEnabled(true),
    "system.runtimes.disable": setEnabled(false),
    ...(options.invite
      ? {
          "system.users.invite": protect(async (_owner, args) => {
            const { email, role, locale = "en" } = cliObject(args.payload, ["email", "role", "locale"]);
            if (locale !== "en" && locale !== "zh-CN" && locale !== "zh-HK" && locale !== "zh-TW")
              throw new CliError("invalidInput");
            return { user: await options.invite!({ email, role, operationId: cliId(args.requestId) }, locale) };
          }),
        }
      : {}),
    "system.runtimes.check": protect(async (owner, args) => {
      const id = cliId(args.runtime);
      const catalog = await options.probe(owner, id);
      const runtime = catalog.runtimes.find((row) => row.id === id);
      if (!runtime) throw new CliError("notFound", 404);
      const { kind, name, enabled, status, capabilities } = runtime;
      return { runtime: { id, kind, name, enabled, status, capabilities } };
    }),
    "system.storage.status": protect(async () => {
      const { mode, revision, kinds, activeProfileId } = await options.storage();
      return { storage: { mode, revision, kinds, configured: activeProfileId !== null } };
    }),
    "system.database.status": protect(async () => {
      const { current, bot, readiness, operation, initialChoiceRequired } = await options.database();
      return {
        database: {
          driver: current.driver,
          botDriver: bot?.current.driver ?? null,
          readiness,
          initialChoiceRequired,
          migration: operation ? { stage: operation.stage, status: operation.status } : null,
        },
      };
    }),
    ...(options.users
      ? {
          "system.users.list": protect(async () => {
            const { users } = await options.users!.list();
            return {
              users: users.map((entry) => {
                const { id, role, enabled, revision, installation } = entry;
                return {
                  id,
                  username: "username" in entry ? entry.username : entry.email,
                  role,
                  enabled,
                  revision,
                  installation,
                };
              }),
            };
          }),
        }
      : {}),
  };
}
