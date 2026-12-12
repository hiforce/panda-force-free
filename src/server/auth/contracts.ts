import type { IncomingMessage, ServerResponse } from "node:http";
export interface PasswordAuth {
  protect?(protection: import("./protection/service.js").LoginProtection): void;
  fresh?(req: IncomingMessage, conversation?: boolean): Promise<boolean>;
  handleSecurity?(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean>;
  handle(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean>;
  isAuthorized(request: IncomingMessage): Promise<boolean>;
  passwordSetupRequired(): boolean;
  installationCode(): string | null;
  watch(request: IncomingMessage, onRevoke: () => void): Promise<() => void>;
  close(): void;
}
