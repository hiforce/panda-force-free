import { once } from "node:events";
import type { Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { errorCode, errorMessage } from "../../shared/errors.js";
import { createRotatingLog, type RotationLimits } from "./rotating-file.js";
import { createDiagnosticTail } from "./diagnostic-tail.js";

export interface LoggedProcessOptions {
  command: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  logging: RotationLimits & { enabled: boolean };
  stdout?: Writable;
  stderr?: Writable;
}

export async function runLoggedProcess({
  command,
  cwd,
  env = process.env,
  logging,
  stdout = process.stdout,
  stderr = process.stderr,
}: LoggedProcessOptions) {
  const writer = logging.enabled ? createRotatingLog(logging) : null;
  const diagnostic = createDiagnosticTail(writer ? Math.min(16384, Math.max(0, logging.maxFileBytes - 256)) : 0);
  let fileFailed = false;
  const record = (stream: "stdout" | "stderr" | "lifecycle", text: string) => {
    if (!writer) return;
    try {
      writer.write(`${new Date().toISOString()} [${stream}] ${text}\n`);
      if (fileFailed) stderr.write("[PandaForce] File logging recovered.\n");
      fileFailed = false;
    } catch (error) {
      if (!fileFailed)
        stderr.write(
          `[PandaForce] File logging failed (${errorCode(error) || errorMessage(error)}); console output continues.\n`,
        );
      fileFailed = true;
    }
  };
  const started = `[PandaForce] Service starting; ${writer ? `logs=${logging.directory}; maxFileBytes=${logging.maxFileBytes}; maxFiles=${logging.maxFiles}` : "file logging disabled"}`;
  stdout.write(started + "\n");
  record("stdout", started);
  const child = Bun.spawn(command, { cwd, env, stdin: "inherit", stdout: "pipe", stderr: "pipe" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const forward = (signal: "SIGINT" | "SIGTERM") => {
    record("lifecycle", `Received ${signal}; stopping service`);
    child.kill(signal);
    timer ||= setTimeout(() => child.kill("SIGKILL"), 10000);
    timer.unref();
  };
  const interrupt = () => forward("SIGINT"),
    terminate = () => forward("SIGTERM");
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  async function copy(source: ReadableStream<Uint8Array>, destination: Writable, stream: "stdout" | "stderr") {
    const decoder = new StringDecoder("utf8");
    let pending = "";
    const flush = (end: boolean) => {
      while (pending.length) {
        const newline = pending.indexOf("\n");
        let count = newline >= 0 && newline <= 16384 ? newline : Math.min(pending.length, 16384);
        if (newline < 0 && pending.length <= 16384 && !end) break;
        if (count && /[\uD800-\uDBFF]/.test(pending[count - 1])) count--;
        record(stream, pending.slice(0, count).replace(/\r$/, ""));
        pending = pending.slice(count + (newline === count ? 1 : 0));
      }
    };
    for await (const chunk of source) {
      if (!destination.write(chunk)) await once(destination, "drain");
      const decoded = decoder.write(chunk);
      if (stream === "stderr") diagnostic.append(decoded);
      pending += decoded;
      flush(false);
    }
    const decoded = decoder.end();
    if (stream === "stderr") diagnostic.append(decoded);
    pending += decoded;
    flush(true);
  }
  try {
    const [, , code] = await Promise.all([
      copy(child.stdout, stdout, "stdout"),
      copy(child.stderr, stderr, "stderr"),
      child.exited,
    ]);
    const failure = code !== 0 ? diagnostic.text() : "";
    record("lifecycle", `Service exited with code ${code}${failure ? "\nLast stderr before exit:\n" + failure : ""}`);
    return code;
  } finally {
    clearTimeout(timer);
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
}
