import { HarnessError } from "../../shared/harness/contracts.js";
import type { MemoryPolicy, MemoryPreferences, ProjectMemoryLanguage } from "../../shared/project-memory/contracts.js";
import { defaultMemoryLanguage, memoryLanguage } from "../../shared/project-memory/language.js";
import type { RecordStore, RecordTransaction } from "../storage-records/contracts.js";
import { decode, save } from "./storage/values.js";
import type { MemoryReader } from "./evidence.js";
import type { ModelReviewPort } from "./model-review.js";
import { defaultPolicy, digest, namespace, policyKey, policyKind } from "./records.js";

/** Owns project memory policy and language preference versions. */
export class MemoryPolicyStore {
  private readonly reader: MemoryReader;

  constructor(
    private readonly metadata: Pick<RecordStore, "transaction" | "read" | "list">,
    private readonly dirtySearch: (
      tx: RecordTransaction,
      owner: string,
      projectId: string,
      createOnly: boolean,
    ) => Promise<void>,
    private readonly resolveModel?: ModelReviewPort["resolve"],
  ) {
    this.reader = { get: (id) => metadata.read(id), list: (kind, owner) => metadata.list(kind, owner) };
  }

  async preferences(owner: string, reader = this.reader): Promise<MemoryPreferences> {
    return (
      decode<MemoryPreferences>(await reader.get("memory-preferences:" + digest(owner))) ?? {
        revision: 0,
        language: defaultMemoryLanguage,
      }
    );
  }

  async setPreferences(owner: string, revision: unknown, selection: unknown) {
    const language = memoryLanguage(selection);
    if (!language || !Number.isSafeInteger(revision) || Number(revision) < 0) throw new HarnessError("invalidInput");
    return this.metadata.transaction(async (tx) => {
      const current = await this.preferences(owner, tx);
      if (current.revision !== revision) throw new HarnessError("conflict", 409);
      if (current.language === language) return current;
      const next = { revision: current.revision + 1, language };
      await save(tx, "memory-preferences:" + digest(owner), "memory-preferences", owner, next);
      return next;
    });
  }

  async projectLanguage(owner: string, project: string, reader = this.reader): Promise<ProjectMemoryLanguage> {
    const key = "memory-language:" + namespace(owner, project);
    const [row, system] = await Promise.all([reader.get(key), this.preferences(owner, reader)]);
    return {
      ...(decode<Pick<ProjectMemoryLanguage, "revision" | "language">>(row) ?? { revision: 0, language: null }),
      inheritedLanguage: system.language,
    };
  }

  async setProjectLanguage(owner: string, project: string, revision: unknown, selection: unknown) {
    const language = selection === null ? null : memoryLanguage(selection);
    if ((selection !== null && !language) || !Number.isSafeInteger(revision) || Number(revision) < 0)
      throw new HarnessError("invalidInput");
    return this.metadata.transaction(async (tx) => {
      const current = await this.projectLanguage(owner, project, tx);
      if (current.revision !== revision) throw new HarnessError("conflict", 409);
      if (current.language === language) return current;
      const next = { revision: current.revision + 1, language };
      const bucket = namespace(owner, project);
      await save(tx, "memory-language:" + bucket, "project-memory-language", bucket, next);
      return { ...next, inheritedLanguage: current.inheritedLanguage };
    });
  }

  async effectiveLanguage(owner: string, project: string, reader = this.reader) {
    const preference = await this.projectLanguage(owner, project, reader);
    const language = preference.language ?? preference.inheritedLanguage;
    return { language, revision: `${preference.revision}:${language}` };
  }

  policy(owner: string, projectId: string, reader = this.reader) {
    return reader.get(policyKey(owner, projectId)).then((row) => {
      const policy = decode<MemoryPolicy & { organization?: true }>(row) ?? defaultPolicy;
      const selection = policy.model?.selection ?? null;
      return {
        revision: policy.revision,
        write: policy.write,
        recall: policy.recall,
        ...(policy.assistantSummaries === true ? { assistantSummaries: true } : {}),
        model: {
          enabled: "organization" in policy && policy.organization === true && policy.model?.enabled === true,
          selection,
        },
      };
    });
  }

  async configure(owner: string, projectId: string, input: MemoryPolicy) {
    const before = await this.policy(owner, projectId);
    if (input.revision !== before.revision) throw new HarnessError("conflict", 409);
    const model = input.model
      ? { enabled: input.model.enabled, selection: input.model.selection ?? before.model.selection }
      : before.model;
    if (model.enabled && (!before.model.enabled || digest(before.model.selection) !== digest(model.selection))) {
      if (!this.resolveModel || !model.selection?.runtimeId) throw new HarnessError("invalidInput");
      model.selection = await this.resolveModel(owner, model.selection);
    }
    return this.metadata.transaction(async (tx) => {
      const prior = await this.policy(owner, projectId, tx);
      if (input.revision !== prior.revision) throw new HarnessError("conflict", 409);
      const next = {
        ...((input.assistantSummaries ?? prior.assistantSummaries) === true ? { assistantSummaries: true } : {}),
        write: input.write,
        recall: input.recall,
        revision: prior.revision + 1,
        model,
      };
      await save(tx, policyKey(owner, projectId), policyKind, namespace(owner, projectId), {
        ...next,
        organization: true,
        owner,
        projectId,
      });
      if (next.write || next.recall) await this.dirtySearch(tx, owner, projectId, true);
      return next;
    });
  }
}
