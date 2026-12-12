import { MediaExecutorError, type MediaConnection, type MediaProvider } from "../../../media-executors/contracts.js";
import {
  bearerAuth,
  createApiTransport,
  decodeBase64Image,
  discardResponse,
  expectRecord,
  imageLimit,
  imagePayloadLimit,
  readJsonPayload,
  taskPattern,
  type MediaApiTransport,
} from "../api-transport.js";
import type { ApiMediaPreset, MediaApiProtocol } from "./contracts.js";

interface ImagesGenerationsSpec {
  id: string;
  check(
    transport: MediaApiTransport,
    connection: MediaConnection,
    signal: AbortSignal,
    modelId: string,
  ): Promise<"connected" | "unverified">;
  extraBody?: Record<string, unknown>;
  resultMode: "b64_json" | "url";
}

async function checkModelEndpoint(
  transport: MediaApiTransport,
  prefix: string,
  connection: MediaConnection,
  signal: AbortSignal,
  modelId: string,
): Promise<"connected"> {
  const response = await transport.request(connection, prefix + encodeURIComponent(modelId), signal);
  discardResponse(response);
  return "connected";
}

function createImagesGenerationsProtocol(spec: ImagesGenerationsSpec): MediaApiProtocol {
  return {
    id: spec.id,
    create(preset: ApiMediaPreset, send: typeof fetch): MediaProvider {
      const transport = createApiTransport({
        authHeaders: bearerAuth,
        downloadHosts: preset.downloadHosts,
        send,
      });
      return {
        check: (connection, signal, model = preset.models[0]!.id) => spec.check(transport, connection, signal, model),
        async submit(connection, input, signal) {
          const response = await transport.request(connection, "/images/generations", signal, {
            prompt: input.prompt,
            model: input.model,
            ...spec.extraBody,
          });
          const { data } = await readJsonPayload(response, imagePayloadLimit, signal);
          if (!Array.isArray(data) || data.length !== 1) throw new MediaExecutorError("invalidResult");
          const item = expectRecord(data[0]);
          const bytes =
            spec.resultMode === "b64_json"
              ? decodeBase64Image(item.b64_json)
              : await transport.download(item.url, signal, imageLimit);
          const invocation = response.headers.get("x-request-id");
          return {
            state: "succeeded",
            bytes,
            ...(invocation && taskPattern.test(invocation) ? { invocationId: invocation } : {}),
          };
        },
      };
    },
  };
}

export const openaiImagesProtocol = createImagesGenerationsProtocol({
  id: "openai-images",
  check: (transport, connection, signal, modelId) =>
    checkModelEndpoint(transport, "/models/", connection, signal, modelId),
  resultMode: "b64_json",
});

export const xaiImagesProtocol = createImagesGenerationsProtocol({
  id: "xai-images",
  check: (transport, connection, signal, modelId) =>
    checkModelEndpoint(transport, "/image-generation-models/", connection, signal, modelId),
  extraBody: { response_format: "b64_json" },
  resultMode: "b64_json",
});

export const recraftImagesProtocol = createImagesGenerationsProtocol({
  id: "recraft-images",
  async check(transport, connection, signal) {
    const response = await transport.request(connection, "/users/me", signal);
    discardResponse(response);
    return "unverified";
  },
  extraBody: { response_format: "b64_json", image_format: "png" },
  resultMode: "b64_json",
});

export const seedreamImagesProtocol = createImagesGenerationsProtocol({
  id: "seedream-images",
  check: async () => "unverified",
  extraBody: { response_format: "b64_json", stream: false, size: "2K" },
  resultMode: "b64_json",
});

export const zhipuImagesProtocol = createImagesGenerationsProtocol({
  id: "zhipu-images",
  check: async () => "unverified",
  resultMode: "url",
});

/** Catalog-only OpenAI presets (audio/text) verify model availability without enabling image/video submission. */
export const openaiModelCatalogProtocol: MediaApiProtocol = {
  id: "openai-model-catalog",
  create(preset: ApiMediaPreset, send: typeof fetch): MediaProvider {
    const transport = createApiTransport({
      authHeaders: bearerAuth,
      downloadHosts: preset.downloadHosts,
      send,
    });
    return {
      check: (connection, signal, model = preset.models[0]!.id) =>
        checkModelEndpoint(transport, "/models/", connection, signal, model),
      async submit() {
        throw new MediaExecutorError("invalidInput");
      },
    };
  },
};

export const openaiImageProtocols: readonly MediaApiProtocol[] = [
  openaiImagesProtocol,
  openaiModelCatalogProtocol,
  xaiImagesProtocol,
  recraftImagesProtocol,
  seedreamImagesProtocol,
  zhipuImagesProtocol,
];
