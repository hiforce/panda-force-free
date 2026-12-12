import type { Admission } from "../security/control/admission.js";
import { join } from "node:path";
import { PERSONAL_CONTENT_SCOPE } from "../../shared/creative/scope.js";
import { reportDiagnostic } from "../../shared/diagnostics.js";
import { mediaBrokerClient, readMediaBrokerToken } from "../creation/integration/media-executors/broker.js";
import { CreationMediaJobs } from "../creation/integration/media-executors/jobs.js";
import { terminalSocketPath } from "../terminal/relay.js";
import type { createApplicationContent } from "./content.js";

export function readMediaWorkerConfig(env = process.env) {
  const socket = env.PANDA_FORCE_MEDIA_EXECUTOR_SOCKET;
  const tokenFile = env.PANDA_FORCE_MEDIA_EXECUTOR_TOKEN_FILE;
  if (Boolean(socket) !== Boolean(tokenFile))
    throw new Error("The media worker requires both its private socket and token file");
  return { socket, tokenFile };
}

export function createApplicationMedia(
  stateRoot: string,
  { socket, tokenFile }: ReturnType<typeof readMediaWorkerConfig>,
  admission?: Admission,
) {
  const configuredTerminalSocket = process.env.PANDA_FORCE_TERMINAL_SOCKET;
  const terminalSocket = configuredTerminalSocket ? terminalSocketPath(configuredTerminalSocket) : undefined;
  const broker = socket && tokenFile ? mediaBrokerClient(socket, () => readMediaBrokerToken(tokenFile)) : undefined;
  const executors: typeof broker =
    broker && admission
      ? {
          ...broker,
          submit: (owner, binding, id, prompt, signal) =>
            admission.run({ owner, source: "media:" + binding.executorId }, signal, (s) =>
              broker.submit(owner, binding, id, prompt, s),
            ),
        }
      : broker;
  const jobs = executors ? new CreationMediaJobs(join(stateRoot, "creation-media", "rendering"), executors) : undefined;

  function recover({ creationFeature, personalContent }: Awaited<ReturnType<typeof createApplicationContent>>) {
    jobs?.start(
      (scope) =>
        scope.projectId === PERSONAL_CONTENT_SCOPE
          ? personalContent.recoverMedia(scope)
          : creationFeature.recoverMedia(scope),
      (error) => reportDiagnostic("creation-media-recovery", error),
    );
  }
  return { terminalSocket, executors, jobs, recover };
}
