import type { HarnessPermissionMode } from "../../../shared/harness/contracts.js";
import { AcpSessionAgent, type AcpLaunchOptions } from "./acp-session.js";

const nativeModes = {
  ask: "default",
  "accept-edits": "auto-edit",
  plan: "plan",
  "full-access": "yolo",
} as const satisfies Partial<Record<HarnessPermissionMode, string>>;

/** The native Qwen Code CLI advertises model, reasoning, image and resume support via ACP. */
export class QwenCodeHarnessAgent extends AcpSessionAgent {
  constructor(
    launch: AcpLaunchOptions,
    private readonly cleanup?: () => Promise<void>,
  ) {
    super(launch, {
      args: ["--acp", "--safe-mode", "--approval-mode", "default"],
      effortId: "reasoning_effort",
      permissionMode: "ask",
      permissionModes: ["ask", "accept-edits", "plan", "full-access"],
      nativeModes,
      visibleThoughts: true,
    });
  }

  override async close() {
    try {
      await super.close();
    } finally {
      await this.cleanup?.();
    }
  }
}
