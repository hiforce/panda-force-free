import {
  StorageSession,
  type StorageMode,
  type StorageTransaction,
  type StorageValue,
} from "../../../shared/storage/session.js";
import { CreationError, type CreationExecution, type CreationTask } from "../contracts.js";
import type { CreationQuestionRecord, CreationQuestionStore } from "../questions/contracts.js";
import { creationDigest, creationInteger, creationUuid, creationUuidFromDigest } from "../validation.js";
import { creationSignature, type CreationTaskRow } from "./records.js";

export const CREATION_QUESTION_LIMIT = 16;

interface QuestionRecords {
  task(owner: string, id: string): StorageValue<CreationTask>;
  row(owner: string, id: string): StorageValue<CreationTaskRow>;
  assertExecution(scope: CreationExecution, now: number): StorageValue<CreationTask>;
  byId(id: string): StorageValue<CreationQuestionRecord | null>;
  owned(owner: string, id: string): StorageValue<CreationQuestionRecord | null>;
  pending(owner: string, taskId: string): StorageValue<CreationQuestionRecord | null>;
  answered(owner: string, taskId: string): StorageValue<CreationQuestionRecord[]>;
  insert(scope: CreationExecution, id: string, digest: string, now: number): StorageValue<unknown>;
  answer(id: string, digest: string, now: number): StorageValue<unknown>;
  restoreBudget(taskId: string): StorageValue<unknown>;
}

/** A detached execution can receive a durable answer and regain one attempt in the same commit. */
export class CreationQuestionsWorkflow<M extends StorageMode> implements CreationQuestionStore {
  private readonly reads: StorageSession<M>;
  private readonly writes: StorageSession<M>;

  constructor(
    mode: M,
    transactions: { read: StorageTransaction<M>; write: StorageTransaction<M> },
    private readonly records: QuestionRecords,
  ) {
    this.reads = new StorageSession(mode, transactions.read, "creation question read");
    this.writes = new StorageSession(mode, transactions.write, "creation question write");
  }

  task(owner: string, id: string) {
    return this.reads.run(() => this.records.task(owner, id));
  }

  assert(scope: CreationExecution, now: number) {
    return this.reads.run(() => this.reads.step(this.records.assertExecution(scope, now), () => undefined));
  }

  get(owner: string, id: string) {
    return this.reads.run(() =>
      this.reads.step(this.records.owned(owner, creationUuid(id)), (question) => {
        if (!question) throw new CreationError("notFound");
        return question;
      }),
    );
  }

  pending(owner: string, taskId: string) {
    return this.reads.transaction(() =>
      this.reads.step(this.records.task(owner, taskId), () => this.records.pending(owner, taskId)),
    );
  }

  answered(owner: string, taskId: string) {
    return this.reads.transaction(() =>
      this.reads.step(this.records.task(owner, taskId), () => this.records.answered(owner, taskId)),
    );
  }

  register(scope: CreationExecution, digest: string, now: number) {
    return this.writes.run(() => {
      creationDigest(digest);
      creationInteger(now);
      return this.writes.transaction<CreationQuestionRecord>(() =>
        this.writes.step(this.records.assertExecution(scope, now), (task) => {
          const id = creationUuidFromDigest(
            creationSignature({
              namespace: "panda-creation-question",
              owner: scope.owner,
              taskId: scope.taskId,
              generation: scope.generation,
              digest,
            }),
          );
          if (task.outputDigest) throw new CreationError("conflict");
          return this.writes.step(this.records.byId(id), (previous) => previous ?? this.insert(scope, id, digest, now));
        }),
      );
    });
  }

  private insert(scope: CreationExecution, id: string, digest: string, now: number) {
    return this.writes.step(this.records.pending(scope.owner, scope.taskId), (pending) => {
      if (pending) throw new CreationError("conflict");
      return this.writes.step(this.records.answered(scope.owner, scope.taskId), (answered) => {
        if (answered.length >= CREATION_QUESTION_LIMIT) throw new CreationError("conflict");
        return this.writes.step(this.records.insert(scope, id, digest, now), () => this.get(scope.owner, id));
      });
    });
  }

  answer(owner: string, id: string, digest: string, now: number) {
    return this.writes.run(() => {
      creationDigest(digest);
      creationInteger(now);
      return this.writes.transaction<CreationQuestionRecord>(() =>
        this.writes.step(this.get(owner, id), (question) =>
          this.writes.step(this.records.row(owner, question.taskId), (row) =>
            this.acceptAnswer(owner, question, row, digest, now),
          ),
        ),
      );
    });
  }

  private acceptAnswer(
    owner: string,
    question: CreationQuestionRecord,
    task: CreationTaskRow,
    digest: string,
    now: number,
  ) {
    if (question.state === "answered") {
      if (question.answerDigest !== digest) throw new CreationError("conflict");
      return question;
    }
    if (
      question.state !== "pending" ||
      task.cancelRequested ||
      task.outputDigest ||
      !["queued", "running"].includes(task.state) ||
      task.generation !== question.generation
    )
      throw new CreationError("conflict");
    return this.writes.step(this.records.answer(question.id, digest, now), () =>
      this.writes.step(this.records.restoreBudget(task.id), () => this.get(owner, question.id)),
    );
  }
}
