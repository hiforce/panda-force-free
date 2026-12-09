import {
  isRuntimeCreationOperationId,
  isRuntimeCreationScope,
  type RuntimeCreationResult,
} from "../../shared/harness/runtime-creation.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { isRecord } from "../../shared/records.js";
import { definitelyRejectedRuntimeCreation, type harnessSettingsApi } from "./settings-api.js";
import type { PendingRuntimeCreation, RuntimeDraft } from "./settings-drafts.js";

function decode(raw: string | null): PendingRuntimeCreation | undefined {
  if (raw === null) return;
  if (raw.length > 8192) throw Error("Invalid runtime creation recovery");
  const value: unknown = JSON.parse(raw);
  if (
    !isRecord(value) ||
    !isRuntimeCreationOperationId(value.operationId) ||
    !isRuntimeCreationScope(value.scope) ||
    !isRecord(value.draft)
  )
    throw Error("Invalid runtime creation recovery");
  const {
    name,
    profileId,
    modelConnectorId,
    model,
    effort,
    enabled,
    botEnabled,
    creationEnabled,
    creationImageUnderstanding,
    makeDefault,
  } = value.draft;
  if (
    typeof name !== "string" ||
    typeof profileId !== "string" ||
    (modelConnectorId !== undefined && typeof modelConnectorId !== "string") ||
    typeof model !== "string" ||
    typeof effort !== "string" ||
    typeof enabled !== "boolean" ||
    typeof botEnabled !== "boolean" ||
    (creationEnabled !== undefined && typeof creationEnabled !== "boolean") ||
    (creationImageUnderstanding !== undefined && typeof creationImageUnderstanding !== "boolean") ||
    typeof makeDefault !== "boolean"
  )
    throw Error("Invalid runtime creation draft");
  return {
    operationId: value.operationId,
    scope: value.scope,
    draft: {
      name,
      profileId,
      ...(typeof modelConnectorId === "string" ? { modelConnectorId } : {}),
      model,
      effort,
      enabled,
      botEnabled,
      ...(creationEnabled === undefined ? {} : { creationEnabled }),
      ...(creationImageUnderstanding === undefined ? {} : { creationImageUnderstanding }),
      makeDefault,
    },
  };
}

/** A tab retains one frozen creation until its own page receives a matching durable receipt. */
export class RuntimeCreationSession {
  private readonly key: string;
  pending?: PendingRuntimeCreation;

  constructor(
    identity: string,
    private readonly api: Pick<ReturnType<typeof harnessSettingsApi>, "create">,
    private readonly t: Translate,
  ) {
    this.key = `panda-force-runtime-creation:${identity}`;
    try {
      this.pending = decode(sessionStorage.getItem(this.key));
    } catch {
      // A damaged or inaccessible record cannot be replaced before sending another write.
    }
  }

  private begin(draft: RuntimeDraft, scope: string): PendingRuntimeCreation | undefined {
    try {
      const existing = decode(sessionStorage.getItem(this.key));
      if (existing) {
        this.pending = existing;
        return;
      }
      const value = { operationId: crypto.randomUUID(), scope, draft: { ...draft } };
      const bytes = JSON.stringify(value);
      sessionStorage.setItem(this.key, bytes);
      if (sessionStorage.getItem(this.key) !== bytes) throw Error("Runtime creation recovery could not be recorded");
      this.pending = value;
      return value;
    } catch {
      throw Error(this.t("harness.creationRecoveryUnavailable"));
    }
  }

  async submit(
    draft: RuntimeDraft,
    scope: string | undefined,
    lifetime: AbortSignal,
  ): Promise<RuntimeCreationResult | undefined> {
    if (this.pending && scope && this.pending.scope !== scope)
      throw Error(this.t("harness.errorCreationAccountChanged"));
    if (!this.pending && !scope) throw Error(this.t("harness.creationResultUnavailable"));
    const pending = this.pending ?? this.begin(draft, scope!);
    if (!pending) return;
    try {
      const result = await this.api.create(pending);
      if (
        result?.receipt?.operationId !== pending.operationId ||
        !isRuntimeCreationOperationId(result.receipt.runtimeId) ||
        result.receipt.revision !== 1 ||
        !Array.isArray(result.catalog?.runtimes) ||
        !Array.isArray(result.catalog?.profiles)
      )
        throw Error(this.t("harness.creationResultUnavailable"));
      return result;
    } catch (error) {
      if (!lifetime.aborted && definitelyRejectedRuntimeCreation(error)) this.settle(pending.operationId);
      if (isRecord(error) && error.deliveryUncertain === true)
        throw Error(this.t("harness.creationResultUnavailable"), { cause: error });
      throw error;
    }
  }

  settle(operationId: string) {
    if (this.pending?.operationId !== operationId) return;
    try {
      if (decode(sessionStorage.getItem(this.key))?.operationId === operationId) sessionStorage.removeItem(this.key);
    } catch {
      // A leftover receipt can be retried with the same ID. It cannot create another runtime.
    }
    this.pending = undefined;
  }
}
