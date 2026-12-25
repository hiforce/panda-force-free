import { createConnection } from "node:net";
import { ImageCapacityRejected, type ApplicationImageRenderer } from "../../engines/application-tools/runtime-port.js";
import { imageProtocol, runImage, type ImageOperation } from "./antigravity-image-cli.js";

function remote(socketPath: string, operation: ImageOperation, signal: AbortSignal) {
  return new Promise<Awaited<ReturnType<typeof runImage>>>((resolve, reject) => {
    const socket = createConnection({ path: socketPath, signal });
    let body = "";
    socket.setEncoding("utf8");
    socket.on("error", reject);
    socket.on("connect", () => socket.write(JSON.stringify({ method: "panda/image", params: operation }) + "\n"));
    socket.on("data", (chunk) => {
      body += chunk;
      if (body.length > 45_000_000) socket.destroy(Error("Oversize image"));
      else if (body.endsWith("\n")) {
        socket.destroy();
        try {
          resolve(JSON.parse(body));
        } catch {
          reject(Error("Invalid image reply"));
        }
      }
    });
    socket.on("close", () => reject(Error("Image service closed")));
  });
}

export function antigravityImageRenderer(
  target: { socketPath: string } | { binary: string; env: NodeJS.ProcessEnv },
): ApplicationImageRenderer {
  const request = (operation: ImageOperation, signal: AbortSignal) =>
    "socketPath" in target
      ? remote(target.socketPath, operation, signal)
      : runImage(target.binary, target.env, operation, signal);
  const cache = new Map<string, { expires: number; value: Promise<string> }>();
  return {
    provider: "antigravity",
    maxReferences: 0,
    maxReferenceBytes: 0,
    async version(model) {
      const key = model ?? "";
      const current = cache.get(key);
      if (current && current.expires > Date.now()) return current.value;
      if (cache.size >= 64) cache.clear();
      const value = request({ model }, AbortSignal.timeout(12000)).then((result) => {
        if (result.version !== imageProtocol) throw Error("Unsupported image service");
        return result.version;
      });
      cache.set(key, { value, expires: Date.now() + 300000 });
      try {
        return await value;
      } catch (error) {
        cache.delete(key);
        throw error;
      }
    },
    async render(prompt, references, signal, model) {
      signal.throwIfAborted();
      if (references.length || !prompt.trim()) throw Error("Text prompt required");
      const result = await request({ model, prompt }, AbortSignal.any([signal, AbortSignal.timeout(185000)]));
      if (
        result.version === imageProtocol &&
        result.failure === "capacityRejected" &&
        !result.image &&
        !result.invocationId
      )
        throw new ImageCapacityRejected();
      if (result.version !== imageProtocol || !result.image || !result.invocationId) throw Error("No generated image");
      return { bytes: Buffer.from(result.image, "base64"), invocationId: result.invocationId };
    },
  };
}
