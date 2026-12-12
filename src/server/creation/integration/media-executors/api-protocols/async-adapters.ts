import { MediaExecutorError, type MediaProvider } from "../../../media-executors/contracts.js";
import {
  bearerAuth,
  createApiTransport,
  discardResponse,
  expectRecord,
  headerAuth,
  imageLimit,
  readJsonPayload,
  taskPattern,
  videoLimit,
} from "../api-transport.js";
import type { ApiMediaPreset, MediaApiProtocol } from "./contracts.js";

const fluxApiHost = /^api(?:\.((?:eu|us)\d{0,3}))?\.bfl\.ai$/;
const fluxDeliveryHost = /^delivery[.-][a-z]{2}\d{1,3}\.bfl\.ai$/;

function fluxTaskId(id: unknown, pollingUrl: unknown) {
  try {
    if (typeof id !== "string" || typeof pollingUrl !== "string" || pollingUrl.length > 1024) throw Error();
    const url = new URL(pollingUrl);
    const host = fluxApiHost.exec(url.hostname);
    const task = (host?.[1] ?? "global") + "_" + id;
    if (
      !host ||
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      url.hash ||
      url.pathname !== "/v1/get_result" ||
      url.search !== "?id=" + id ||
      !taskPattern.test(id) ||
      !taskPattern.test(task)
    )
      throw Error();
    return task;
  } catch {
    throw new MediaExecutorError("uncertain");
  }
}

export const bflFluxImageProtocol: MediaApiProtocol = {
  id: "bfl-flux-image",
  create(preset: ApiMediaPreset, send: typeof fetch): MediaProvider {
    const transport = createApiTransport({
      authHeaders: headerAuth("x-key"),
      downloadHosts: preset.downloadHosts,
      allowDownloadHost: (hostname) => fluxDeliveryHost.test(hostname),
      send,
    });
    return {
      check: async () => "unverified",
      async submit(connection, input, signal) {
        const response = await transport.request(connection, "/" + input.model, signal, {
          prompt: input.prompt,
          width: 1024,
          height: 1024,
          output_format: "png",
        });
        const reply = await readJsonPayload(response, 65536, signal).catch(() => {
          throw new MediaExecutorError("uncertain");
        });
        return { state: "pending", taskId: fluxTaskId(reply.id, reply.polling_url) };
      },
      async poll(connection, taskId, signal) {
        const task = /^(global|(?:eu|us)\d{0,3})_([a-z\d][a-z\d_-]*)$/i.exec(taskId);
        if (!task || !taskPattern.test(taskId)) throw new MediaExecutorError("invalidInput");
        const [, region, id] = task;
        const host = region === "global" ? "api.bfl.ai" : "api." + region + ".bfl.ai";
        const response = await transport.request(connection, "/get_result?id=" + id, signal, undefined, {
          baseUrl: "https://" + host + "/v1",
        });
        const reply = await readJsonPayload(response, 65536, signal);
        if (reply.id !== id) throw new MediaExecutorError("invalidResult");
        if (["Pending", "Reasoning", "Generating"].includes(String(reply.status))) return { state: "pending", taskId };
        if (
          ["Error", "Task not found", "Request Moderated", "Content Moderated", "No Card Generated"].includes(
            String(reply.status),
          )
        )
          return { state: "failed" };
        if (reply.status !== "Ready") throw new MediaExecutorError("invalidResult");
        const bytes = await transport.download(expectRecord(reply.result).sample, signal, imageLimit);
        return { state: "succeeded", bytes, invocationId: id };
      },
    };
  },
};

export const volcengineSeedanceVideoProtocol: MediaApiProtocol = {
  id: "volcengine-seedance-video",
  create(preset: ApiMediaPreset, send: typeof fetch): MediaProvider {
    const transport = createApiTransport({
      authHeaders: bearerAuth,
      downloadHosts: preset.downloadHosts,
      send,
    });
    return {
      async check(connection, signal) {
        const response = await transport.request(connection, "/contents/generations/tasks?page_size=1", signal);
        discardResponse(response);
        // The task list authenticates the key but does not prove generation access for a model.
        return "unverified";
      },
      async submit(connection, input, signal) {
        const response = await transport.request(connection, "/contents/generations/tasks", signal, {
          model: input.model,
          content: [{ type: "text", text: input.prompt }],
          resolution: "480p",
          duration: 5,
          ratio: "16:9",
          watermark: true,
        });
        const { id } = await readJsonPayload(response, 65536, signal).catch(() => {
          throw new MediaExecutorError("uncertain");
        });
        if (typeof id !== "string" || !taskPattern.test(id)) throw new MediaExecutorError("uncertain");
        return { state: "pending", taskId: id };
      },
      async poll(connection, taskId, signal) {
        if (!taskPattern.test(taskId)) throw new MediaExecutorError("invalidInput");
        const reply = await readJsonPayload(
          await transport.request(connection, "/contents/generations/tasks/" + taskId, signal),
          65536,
          signal,
        );
        if (reply.id !== taskId) throw new MediaExecutorError("invalidResult");
        if (["failed", "cancelled", "expired"].includes(String(reply.status))) return { state: "failed" };
        if (reply.status === "queued" || reply.status === "running") return { state: "pending", taskId };
        if (reply.status !== "succeeded") throw new MediaExecutorError("invalidResult");
        const bytes = await transport.download(expectRecord(reply.content).video_url, signal, videoLimit);
        return { state: "succeeded", bytes, invocationId: taskId };
      },
    };
  },
};

export const asyncMediaProtocols: readonly MediaApiProtocol[] = [bflFluxImageProtocol, volcengineSeedanceVideoProtocol];
