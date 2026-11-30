import { CliError, cliObject, cliRegistration, cliServer, type CliErrorCode } from "../shared/cli/contracts.js";
import type { CliUploadKind, CliExportKind } from "../shared/cli/transfers.js";
import { CLI_COMMANDS, type CliCommandId } from "../shared/cli/commands.js";
import { cliCommandArguments } from "../shared/cli/schema.js";
import type { CliProfiles } from "./profiles.js";
const codes = [
  "invalidInput",
  "authenticationRequired",
  "forbidden",
  "notFound",
  "conflict",
  "limit",
  "unavailable",
  "configuration",
  "notReady",
  "indexChanged",
];
export class PandaClient {
  constructor(
    private readonly profiles: CliProfiles,
    private readonly profile: string,
    private readonly transport = fetch,
    private readonly timeoutMs = 60000,
  ) {}
  async setup(baseUrl: string, apiKey: string) {
    const server = cliServer(baseUrl);
    if (!/^pfk_[a-f0-9]{24}_[a-zA-Z0-9_-]{43}$/.test(apiKey)) throw new CliError("authenticationRequired", 401);
    const response = await this.send(server, apiKey, "setup");
    const registration = cliRegistration({
      ...cliObject(response.data, ["clientId", "kind"]),
      server,
      schema: 1,
      protocol: 1,
      credentialRef: "credentials.json",
    });
    await this.profiles.register(this.profile, registration);
    await this.profiles.login(this.profile, apiKey);
    return { connected: true, profile: this.profile, server, kind: registration.kind };
  }
  async request(path: "session" | "execute", input?: { command: CliCommandId; args: Record<string, unknown> }) {
    const { registration, apiKey } = await this.profiles.credentials(this.profile);
    return this.send(registration.server, apiKey, path, registration.clientId, input);
  }
  async download(
    input:
      | { project: string; id: string; version: string }
      | { project: string; kind: "workspace"; path: string; sha256: string }
      | { project: "personal"; kind: CliExportKind; id: string; version: string; sha256: string },
  ) {
    const { registration, apiKey } = await this.profiles.credentials(this.profile);
    const response = await this.sendRequest(registration.server, apiKey, "artifact", registration.clientId, input);
    if (!response.ok) await this.readReply(response);
    return response;
  }
  async upload(project: string, kind: CliUploadKind, bytes: Uint8Array<ArrayBuffer>) {
    const { registration, apiKey } = await this.profiles.credentials(this.profile);
    return this.readReply(
      await this.sendRequest(registration.server, apiKey, "upload", registration.clientId, undefined, {
        project,
        kind,
        bytes,
      }),
    );
  }
  private async sendRequest(
    server: string,
    apiKey: string,
    path: "setup" | "session" | "execute" | "artifact" | "upload",
    clientId?: string,
    input?: Record<string, unknown>,
    upload?: { project: string; kind: CliUploadKind; bytes: Uint8Array<ArrayBuffer> },
  ) {
    try {
      return await this.transport(server + "/api/cli/v1/" + path, {
        method: input || upload ? "POST" : "GET",
        headers: {
          authorization: "Bearer " + apiKey,
          ...(clientId ? { "x-panda-client-id": clientId } : {}),
          "x-panda-cli-protocol": "1",
          "content-type": upload ? "application/octet-stream" : "application/json",
          ...(upload ? { "x-panda-project": upload.project, "x-panda-upload-kind": upload.kind } : {}),
        },
        ...(upload ? { body: upload.bytes } : input ? { body: JSON.stringify({ schema: 1, ...input }) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new CliError("unavailable", 503);
    }
  }
  private async send(
    server: string,
    apiKey: string,
    path: "setup" | "session" | "execute",
    clientId?: string,
    input?: { command: CliCommandId; args: Record<string, unknown> },
  ) {
    return this.readReply(await this.sendRequest(server, apiKey, path, clientId, input));
  }
  private async readReply(response: Response) {
    if (!response.body) throw new CliError("unavailable", 503);
    const reader = response.body.getReader();
    let bytes = 0;
    const chunks: Uint8Array[] = [];
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > 4 * 1024 * 1024) throw new CliError("limit", 413);
        chunks.push(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error instanceof CliError ? error : new CliError("unavailable", 503);
    } finally {
      reader.releaseLock();
    }
    let body: Record<string, unknown>;
    try {
      body = cliObject(JSON.parse(Buffer.concat(chunks).toString("utf8")), ["schema", "requestId", "data", "error"]);
    } catch {
      throw new CliError("unavailable", 503);
    }
    if (body.schema !== 1 || typeof body.requestId !== "string") throw new CliError("unavailable", 503);
    if (!response.ok) {
      const error = body.error as { code?: unknown } | undefined;
      throw new CliError(
        codes.includes(String(error?.code)) ? (error!.code as CliErrorCode) : "unavailable",
        response.status,
      );
    }
    if (!("data" in body) || "error" in body) throw new CliError("unavailable", 503);
    return body;
  }
  async execute(command: CliCommandId, args: Record<string, unknown>) {
    const spec = CLI_COMMANDS.find((entry) => entry.id === command);
    if (!spec) throw new CliError("notFound", 404);
    return this.request("execute", { command, args: cliCommandArguments(spec, args) });
  }
}
