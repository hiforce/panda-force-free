import { isRecord } from "../../../../../shared/records.js";
import { MediaExecutorError, type MediaProvider } from "../../../media-executors/contracts.js";
import {
  bearerAuth,
  createApiTransport,
  decodeBase64Image,
  discardResponse,
  expectFirstRecord,
  expectRecord,
  headerAuth,
  imageLimit,
  imagePayloadLimit,
  prefixedAuth,
  readJsonPayload,
  responseBytes,
} from "../api-transport.js";
import type { ApiMediaPreset, MediaApiProtocol } from "./contracts.js";

export const stabilityImageProtocol: MediaApiProtocol = {
  id: "stability-image",
  create(preset: ApiMediaPreset, send: typeof fetch): MediaProvider {
    const transport = createApiTransport({
      authHeaders: bearerAuth,
      downloadHosts: preset.downloadHosts,
      send,
    });
    return {
      check: async () => "unverified",
      async submit(connection, input, signal) {
        const form = new FormData();
        form.set("prompt", input.prompt);
        form.set("output_format", "png");
        const diffusion = input.model.startsWith("sd3.");
        if (diffusion) form.set("model", input.model);
        const response = await transport.request(
          connection,
          "/v2beta/stable-image/generate/" + (diffusion ? "sd3" : input.model),
          signal,
          form,
          { accept: "image/*" },
        );
        if (response.headers.get("finish-reason")?.toLowerCase() === "content_filtered") {
          discardResponse(response);
          throw new MediaExecutorError("failed");
        }
        return { state: "succeeded", bytes: await responseBytes(response, imageLimit, signal) };
      },
    };
  },
};

export const googleInteractionsImageProtocol: MediaApiProtocol = {
  id: "google-interactions-image",
  create(preset: ApiMediaPreset, send: typeof fetch): MediaProvider {
    const transport = createApiTransport({
      authHeaders: headerAuth("x-goog-api-key"),
      downloadHosts: preset.downloadHosts,
      send,
    });
    return {
      async check(connection, signal, model = preset.models[0]!.id) {
        const response = await transport.request(connection, "/models/" + encodeURIComponent(model), signal);
        discardResponse(response);
        return "connected";
      },
      async submit(connection, input, signal) {
        const response = await transport.request(connection, "/interactions", signal, {
          model: input.model,
          input: [{ type: "text", text: input.prompt }],
          store: false,
          response_format: { type: "image" },
        });
        const { steps } = await readJsonPayload(response, imagePayloadLimit, signal);
        const outputs = Array.isArray(steps)
          ? steps.flatMap((step) =>
              isRecord(step) && step.type === "model_output" && Array.isArray(step.content) ? step.content : [],
            )
          : [];
        const bytes = decodeBase64Image(
          expectRecord(outputs.find((item) => isRecord(item) && item.type === "image")).data,
        );
        return { state: "succeeded", bytes };
      },
    };
  },
};

export const ideogramImageProtocol: MediaApiProtocol = {
  id: "ideogram-image",
  create(preset: ApiMediaPreset, send: typeof fetch): MediaProvider {
    const transport = createApiTransport({
      authHeaders: headerAuth("Api-Key"),
      downloadHosts: preset.downloadHosts,
      send,
    });
    return {
      async check(connection, signal, model = preset.models[0]!.id) {
        const response = await transport.request(connection, "/image/generate/" + model + "?dry_run=true", signal, {
          prompt: "A white square on a navy background.",
          num_images: 1,
        });
        discardResponse(response);
        return "connected";
      },
      async submit(connection, input, signal) {
        const response = await transport.request(connection, "/image/generate/" + input.model, signal, {
          prompt: input.prompt,
          num_images: 1,
        });
        const { data } = await readJsonPayload(response, 65536, signal);
        const image = expectFirstRecord(data);
        if (image.is_image_safe === false) throw new MediaExecutorError("failed");
        return { state: "succeeded", bytes: await transport.download(image.url, signal, imageLimit) };
      },
    };
  },
};

export const dashscopeImageProtocol: MediaApiProtocol = {
  id: "dashscope-image",
  create(preset: ApiMediaPreset, send: typeof fetch): MediaProvider {
    const transport = createApiTransport({
      authHeaders: bearerAuth,
      downloadHosts: preset.downloadHosts,
      send,
    });
    return {
      check: async () => "unverified",
      async submit(connection, input, signal) {
        const response = await transport.request(
          connection,
          "/services/aigc/multimodal-generation/generation",
          signal,
          {
            model: input.model,
            input: { messages: [{ role: "user", content: [{ text: input.prompt }] }] },
            parameters: { size: "2K", n: 1 },
          },
        );
        const { output } = await readJsonPayload(response, 65536, signal);
        const { content } = expectRecord(expectFirstRecord(expectRecord(output).choices).message);
        const image = Array.isArray(content)
          ? content.find((part) => isRecord(part) && typeof part.image === "string")
          : undefined;
        return { state: "succeeded", bytes: await transport.download(expectRecord(image).image, signal, imageLimit) };
      },
    };
  },
};

export const falImageProtocol: MediaApiProtocol = {
  id: "fal-image",
  create(preset: ApiMediaPreset, send: typeof fetch): MediaProvider {
    const transport = createApiTransport({
      authHeaders: prefixedAuth("Key "),
      downloadHosts: preset.downloadHosts,
      send,
    });
    return {
      check: async () => "unverified",
      async submit(connection, input, signal) {
        const response = await transport.request(connection, "/" + input.model, signal, {
          prompt: input.prompt,
          num_images: 1,
          sync_mode: true,
        });
        const { images } = await readJsonPayload(response, imagePayloadLimit, signal);
        const { url } = expectFirstRecord(images);
        const encoded = typeof url === "string" && /^data:image\/(?:png|jpeg|webp);base64,/.test(url);
        const bytes = encoded
          ? decodeBase64Image(url.slice(url.indexOf(",") + 1))
          : await transport.download(url, signal, imageLimit);
        return { state: "succeeded", bytes };
      },
    };
  },
};

export const syncImageProtocols: readonly MediaApiProtocol[] = [
  stabilityImageProtocol,
  googleInteractionsImageProtocol,
  ideogramImageProtocol,
  dashscopeImageProtocol,
  falImageProtocol,
];
