import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { mkdir, mkdtemp, open, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const agent =
  '---\nname: panda-image\ndescription: Image generation\ntools: ["generate_image"]\nmainAgent: true\nsubagent: false\ninheritCustomizations: false\ninheritMcp: false\ncommandExecutionPolicy: "off"\n---\nCall generate_image exactly once for the supplied image description. Use ImageName panda_output. Do not use any other tools. Report the resulting path.';
export const imageProtocol = "1.0.0";
export interface ImageOperation {
  model?: string;
  prompt?: string;
}
class CapacityRejected extends Error {}

export function imageEvents(output: string, render: boolean) {
  const events = output
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const first = events[0],
    id = first?.conversation_id;
  if (
    first?.event !== "init" ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) ||
    first.init?.agent !== "panda-image" ||
    !first.init?.tools?.includes("generate_image")
  )
    throw Error("Image tool unavailable");
  if (render) {
    const result = events.at(-1)?.result;
    const tools = events.map((e) => e.step_update).filter((step) => step?.tool_name);
    // A provider refusal is safe to retry only when every invocation is accounted for.
    const failed = tools.filter((step) => step.state === "ERROR");
    const refusal = failed[0];
    if (
      events.at(-1)?.event === "result" &&
      result?.conversation_id === id &&
      failed.length === 1 &&
      Number.isInteger(refusal.step_index) &&
      tools.every(
        (step) =>
          step.conversation_id === id &&
          step.tool_name === "generate_image" &&
          step.step_index === refusal.step_index &&
          (step.state === "ACTIVE" || step.state === "ERROR"),
      ) &&
      refusal.tool_info?.error?.type === "TOOL_ERROR" &&
      /^image failed to generate: transport error \(Unavailable, HTTP 503\): No capacity available for model /i.test(
        refusal.tool_info.error.message,
      )
    )
      throw new CapacityRejected("Provider rejected image generation");
    if (
      result?.status !== "SUCCESS" ||
      result.conversation_id !== id ||
      tools.some((step) => step.conversation_id !== id || step.tool_name !== "generate_image") ||
      tools.filter((step) => step.state === "DONE" && !step.tool_info?.error).length !== 1
    )
      throw Error("No successful image call");
  }
  return id as string;
}

export async function runImage(binary: string, env: NodeJS.ProcessEnv, request: ImageOperation, signal: AbortSignal) {
  const { model, prompt } = request;
  if (
    !env.HOME ||
    (model !== undefined && (typeof model !== "string" || !/^[a-zA-Z0-9][\w.:/-]{0,179}$/.test(model))) ||
    (prompt !== undefined && (typeof prompt !== "string" || !prompt.trim() || prompt.length > 65536))
  )
    throw Error("Invalid image operation");
  const cwd = await mkdtemp(join(tmpdir(), "panda-agy-image-"));
  const run = (args: string[], input = "") =>
    new Promise<string>((resolve, reject) => {
      const child = execFile(
        binary,
        args,
        { cwd, env, signal, maxBuffer: 4 * 1024 * 1024, timeout: prompt ? 180000 : 8500 },
        (error, stdout) => {
          if (error) reject(Error("Antigravity unavailable"));
          else resolve(stdout);
        },
      );
      child.stdin?.on("error", () => {}).end(input);
    });
  try {
    await mkdir(join(cwd, ".agents", "agents"), { recursive: true });
    await writeFile(join(cwd, ".agents", "agents", "panda-image.md"), agent, { mode: 0o600 });
    if (!prompt) await run(["login", "--status"]);
    const output = await run(
      [
        "--no-server",
        "--sandbox",
        "--disable-slash-commands",
        "--agent",
        "panda-image",
        ...(model ? ["--model", model] : []),
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "-p",
        "",
      ],
      prompt ? JSON.stringify({ event: "user", message: { text: prompt, content: prompt } }) + "\n" : "",
    );
    let id;
    try {
      id = imageEvents(output, !!prompt);
    } catch (error) {
      if (error instanceof CapacityRejected) return { version: imageProtocol, failure: "capacityRejected" as const };
      throw error;
    }
    if (!prompt) return { version: imageProtocol };
    signal.throwIfAborted();
    // Never open paths found in model output. Only accept this fresh conversation's single raster.
    const directory = join(env.HOME, ".gemini", "antigravity-cli", "brain", id);
    const files = (await readdir(directory)).filter((name) => /^[\w-]+_\d+\.(jpg|jpeg|png|webp)$/i.test(name));
    if (files.length !== 1 || (await realpath(directory)) !== directory) throw Error("Image missing or ambiguous");
    const file = await open(
      join(directory, files[0]!),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await file.stat();
      if (!info.isFile() || info.nlink !== 1 || info.size < 1 || info.size > 32 * 1024 * 1024)
        throw Error("Invalid image");
      const bytes = await file.readFile({ signal });
      if (bytes.length !== info.size) throw Error("Image changed");
      return { version: imageProtocol, invocationId: id, image: bytes.toString("base64") };
    } finally {
      await file.close();
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
