import { expect, test } from "bun:test";
import { FileEditorSession } from "../../src/client/documents/files/session.js";
import type { FileEditorApi, FileEditorCommand } from "../../src/client/documents/files/api.js";
import {
  fileRecovery,
  type FileEditorRecovery,
  type FileRecoveryPort,
} from "../../src/client/documents/files/recovery.js";
import type { DocumentEditorSnapshot } from "../../src/shared/documents/working-copy.js";
import { projectDocumentFixture } from "../support/project-document-fixture.js";
import { DocumentApiError } from "../../src/client/documents/api.js";

function setup() {
  const saved = projectDocumentFixture();
  const snapshot: DocumentEditorSnapshot = {
    saved,
    working: {
      title: saved.revision.title,
      locale: saved.revision.locale,
      content: saved.revision.content,
      resources: [],
    },
    draft: {
      version: 0,
      savedRevisionId: saved.revision.id,
      baseRevisionId: saved.revision.id,
      dirty: false,
      stale: false,
      updatedAt: 1,
    },
  };
  let cache: FileEditorRecovery | null = null;
  const recovery: FileRecoveryPort = {
    read: () => structuredClone(cache),
    write: (value) => {
      cache = structuredClone(value);
    },
  };
  const commands: FileEditorCommand[] = [];
  const api: FileEditorApi = {
    open: async () => structuredClone(snapshot),
    execute: async (command) => {
      commands.push(structuredClone(command));
      if (command.kind === "autosave")
        return {
          operationId: command.input.operationId,
          documentId: saved.document.id,
          version: 1,
          baseRevisionId: saved.revision.id,
          updatedAt: 2,
        };
      return {
        changed: true,
        commit: "commit",
        detail: {
          ...saved,
          document: { ...saved.document, revision: 2, revisionId: "new-revision" },
          revision: { ...saved.revision, ...commands[0]?.input.working, id: "new-revision", number: 2 },
        },
      };
    },
  };
  return { api, recovery, commands, snapshot, cache: () => cache };
}
test("autosave acknowledges a working generation and explicit save alone advances source version", async () => {
  const f = setup(),
    s = await FileEditorSession.open(f.api, f.recovery, () => {});
  s.update({ ...s.working, title: "Edited" });
  await s.autosave();
  expect(s.unsent).toBe(false);
  expect(s.dirty).toBe(true);
  expect(s.snapshot.saved.document.revision).toBe(1);
  await s.save();
  expect(f.commands.map((c) => c.kind)).toEqual(["autosave", "save"]);
  expect(s.snapshot.saved.document.revision).toBe(2);
  expect(s.dirty).toBe(false);
  expect(f.cache()).toBeNull();
});
test("typing during a delayed autosave is retained and sent with the acknowledged generation", async () => {
  const f = setup(),
    execute = f.api.execute;
  let release!: () => void;
  f.api.execute = async (command) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return execute(command);
  };
  const s = await FileEditorSession.open(f.api, f.recovery, () => {});
  s.update({ ...s.working, title: "First" });
  const pending = s.autosave();
  s.update({ ...s.working, title: "Newer typing" });
  release();
  await pending;
  expect(s.working.title).toBe("Newer typing");
  expect(s.unsent).toBe(true);
  expect(f.cache()?.working.title).toBe("Newer typing");
  f.api.execute = execute;
  await s.autosave();
  expect(f.commands[1]?.input.version).toBe(1);
  expect(f.commands[1]?.input.working?.title).toBe("Newer typing");
});
test("an unknown autosave outcome survives reopen and retries the exact request before further changes", async () => {
  const f = setup(),
    execute = f.api.execute;
  f.api.execute = async (command) => {
    f.commands.push(structuredClone(command));
    throw Error("Response lost");
  };
  let s = await FileEditorSession.open(f.api, f.recovery, () => {});
  s.update({ ...s.working, title: "Recover me" });
  await expect(s.autosave()).rejects.toThrow();
  const frozen = structuredClone(f.commands[0]);
  expect(f.cache()?.pending).toEqual(frozen);
  f.api.execute = execute;
  s = await FileEditorSession.open(f.api, f.recovery, () => {});
  await s.autosave();
  expect(f.commands[1]).toEqual(frozen);
  expect(s.uncertain).toBe(false);
  expect(s.working.title).toBe("Recover me");
});
test("concurrent remote updates preserve local recovery and prevent overwriting the newer generation", async () => {
  const f = setup(),
    s = await FileEditorSession.open(f.api, f.recovery, () => {});
  s.update({ ...s.working, title: "Local" });
  f.snapshot.draft.version = 9;
  const reopened = await FileEditorSession.open(f.api, f.recovery, () => {});
  expect(reopened.conflict).toBe(true);
  expect(reopened.working.title).toBe("Local");
  await expect(reopened.save()).rejects.toBeInstanceOf(DocumentApiError);
  expect(f.commands).toHaveLength(0);
});
test("storage failures stop mutation before transport", async () => {
  const f = setup(),
    s = await FileEditorSession.open(f.api, f.recovery, () => {});
  s.update({ ...s.working, title: "Local" });
  f.recovery.write = () => {
    throw Error("Quota");
  };
  await expect(s.autosave()).rejects.toThrow("Quota");
  expect(f.commands).toHaveLength(0);
  expect(s.working.title).toBe("Local");
});

test("a definitive conflict retains editable text until an explicitly requested discard reloads the saved source", async () => {
  const f = setup(),
    execute = f.api.execute;
  f.api.execute = async () => {
    throw new DocumentApiError(409, { messageId: "documents.conflict" });
  };
  const s = await FileEditorSession.open(f.api, f.recovery, () => {});
  s.update({ ...s.working, title: "Preserve local" });
  await expect(s.autosave()).rejects.toBeInstanceOf(DocumentApiError);
  expect(s.conflict).toBe(true);
  expect(f.cache()?.working.title).toBe("Preserve local");
  f.api.execute = async (command) =>
    command.kind === "discard"
      ? {
          operationId: command.input.operationId,
          documentId: f.snapshot.saved.document.id,
          version: 2,
          baseRevisionId: f.snapshot.saved.revision.id,
          updatedAt: 3,
        }
      : execute(command);
  await s.discard();
  expect(s.conflict).toBe(false);
  expect(s.working.title).toBe(f.snapshot.saved.revision.title);
  expect(s.dirty).toBe(false);
});

test("new typing during a saved-version request remains a recoverable draft on the resulting source version", async () => {
  const f = setup(),
    execute = f.api.execute;
  const s = await FileEditorSession.open(f.api, f.recovery, () => {});
  s.update({ ...s.working, title: "Checkpoint title" });
  await s.autosave();
  let release!: () => void;
  f.api.execute = async (command) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return execute(command);
  };
  const saving = s.save();
  await Promise.resolve();
  s.update({ ...s.working, title: "Typed during checkpoint" });
  release();
  await saving;
  expect(s.snapshot.saved.document.revision).toBe(2);
  expect(s.working.title).toBe("Typed during checkpoint");
  expect(s.unsent).toBe(true);
  expect(f.cache()?.baseRevisionId).toBe("new-revision");
});

test("validation failures can be corrected without falsely entering a concurrency conflict", async () => {
  const f = setup(),
    execute = f.api.execute,
    s = await FileEditorSession.open(f.api, f.recovery, () => {});
  f.api.execute = async () => {
    throw new DocumentApiError(400, { messageId: "documents.invalidInput" });
  };
  s.update({ ...s.working, title: "" });
  await expect(s.autosave()).rejects.toBeInstanceOf(DocumentApiError);
  expect(s.conflict).toBe(false);
  expect(s.uncertain).toBe(false);
  expect(s.unsent).toBe(true);
  f.api.execute = execute;
  s.update({ ...s.working, title: "Corrected title" });
  await s.autosave();
  expect(s.unsent).toBe(false);
  expect(s.working.title).toBe("Corrected title");
});

test("a completed external source edit refreshes a clean session and clears obsolete recovery state", async () => {
  const f = setup(),
    s = await FileEditorSession.open(f.api, f.recovery, () => {}),
    saved = projectDocumentFixture(2, "doc-1", "Reviewed original");
  f.api.open = async () => ({
    saved,
    working: { ...f.snapshot.working, content: saved.revision.content },
    draft: { ...f.snapshot.draft, savedRevisionId: saved.revision.id, baseRevisionId: saved.revision.id },
  });
  await s.refreshSaved(2);
  expect(s.snapshot.saved).toEqual(saved);
  expect(s.working.content).toBe("Reviewed original");
  expect(s.dirty).toBe(false);
  expect(f.cache()).toBeNull();
  await expect(s.refreshSaved(3)).rejects.toMatchObject({ status: 409 });
  expect(s.snapshot.saved).toEqual(saved);
});

test("typing while an applied source version is loading cannot be replaced by its late response", async () => {
  const f = setup(),
    s = await FileEditorSession.open(f.api, f.recovery, () => {});
  let resolve!: (snapshot: DocumentEditorSnapshot) => void;
  f.api.open = () =>
    new Promise<DocumentEditorSnapshot>((done) => {
      resolve = done;
    });
  const pending = s.refreshSaved(2),
    saved = projectDocumentFixture(2, "doc-1", "A remote source edit");
  s.update({ ...s.working, title: "Typed while loading" });
  resolve({
    saved,
    working: { ...f.snapshot.working, content: saved.revision.content },
    draft: { ...f.snapshot.draft, savedRevisionId: saved.revision.id, baseRevisionId: saved.revision.id },
  });
  await expect(pending).rejects.toMatchObject({ status: 409 });
  expect(s.working.title).toBe("Typed while loading");
  expect(f.cache()?.working.title).toBe("Typed while loading");
  expect(s.snapshot.saved.document.revision).toBe(1);
});

test("a delayed source read cannot roll back a completed save in the same editor", async () => {
  const f = setup();
  const session = await FileEditorSession.open(f.api, f.recovery, () => {});
  let finish!: (snapshot: DocumentEditorSnapshot) => void;
  f.api.open = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const reading = session.refreshSaved(1);
  const stale = structuredClone(f.snapshot);
  session.update({ ...session.working, title: "A newer saved version" });
  await session.save();
  expect(session.snapshot.saved.document.revision).toBe(2);
  expect(session.dirty).toBe(false);

  finish(stale);
  await expect(reading).rejects.toMatchObject({ status: 409 });
  expect(session.snapshot.saved.document.revision).toBe(2);
  expect(session.working.title).toBe("A newer saved version");
});

function reopenableFile() {
  const f = setup();
  const revision = crypto.randomUUID();
  f.snapshot.saved.revision.id = revision;
  f.snapshot.saved.document.revisionId = revision;
  f.snapshot.draft.savedRevisionId = revision;
  f.snapshot.draft.baseRevisionId = revision;
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
  const recover = () => fileRecovery("owner", "project", f.snapshot.saved.document.id, storage);
  return { ...f, recover };
}

test("continuous recovery changes stop the read without taking recovery ownership", async () => {
  const f = setup();
  const open = f.api.open;
  let reads = 0;
  let revision = 0;
  let releases = 0;
  f.api.open = () => {
    if (++reads > 4) throw Error("Snapshot retry budget exceeded");
    return open();
  };
  const recovery: FileRecoveryPort = {
    read: () => null,
    write: () => {
      throw Error("Unexpected recovery write");
    },
    revision: () => revision++,
    claim: () => {
      throw Error("Unexpected recovery claim");
    },
    release: () => {
      releases++;
    },
  };
  await expect(FileEditorSession.open(f.api, recovery, () => {})).rejects.toMatchObject({ status: 409 });
  expect(reads).toBe(4);
  expect(releases).toBe(1);
});

test("an applied source read started before navigation cannot update a retired editor", async () => {
  const f = reopenableFile();
  let changes = 0;
  const original = await FileEditorSession.open(f.api, f.recover(), () => {
    changes++;
  });
  const open = f.api.open;
  let finish!: (snapshot: DocumentEditorSnapshot) => void;
  f.api.open = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const pending = original.refreshSaved(2);
  original.retire();

  f.api.open = open;
  const recovery = f.recover();
  const reopened = await FileEditorSession.open(f.api, recovery, () => {});
  reopened.update({ ...reopened.working, title: "Typing after reopening" });
  const fresh = await open();
  fresh.saved = projectDocumentFixture(2, "doc-1", "Published source");
  fresh.working.content = fresh.saved.revision.content;
  finish(fresh);
  await pending;

  expect(changes).toBe(0);
  expect(original.snapshot.saved.document.revision).toBe(1);
  expect(reopened.working.title).toBe("Typing after reopening");
  expect(recovery.read()?.working.title).toBe("Typing after reopening");
  reopened.retire();
});

test("returning to a file keeps the new recovery record when the earlier editor acknowledges a write", async () => {
  const f = reopenableFile(),
    recover = f.recover,
    revision = f.snapshot.saved.revision.id;
  type Acknowledgement = Awaited<ReturnType<FileEditorApi["execute"]>>;
  let acknowledge!: () => void;
  f.api.execute = async (command): Promise<Acknowledgement> => {
    f.commands.push(structuredClone(command));
    if (command.kind !== "autosave") throw Error("Unexpected checkpoint");
    const result = {
      operationId: command.input.operationId,
      documentId: f.snapshot.saved.document.id,
      version: command.input.version + 1,
      baseRevisionId: revision,
      updatedAt: 2,
    };
    if (f.commands.length === 1) await new Promise<void>((resolve) => (acknowledge = resolve));
    return result;
  };

  const originalRecovery = recover();
  const original = await FileEditorSession.open(f.api, originalRecovery, () => {});
  original.update({ ...original.working, title: "First edit" });
  const oldWrite = original.save();
  original.retire();

  const reopenedRecovery = recover();
  const reopened = await FileEditorSession.open(f.api, reopenedRecovery, () => {});
  reopened.update({ ...reopened.working, title: "Typed after reopening" });
  const originalCommand = f.commands[0];
  expect(reopenedRecovery.read()?.pending).toEqual(originalCommand);

  acknowledge();
  await expect(oldWrite).rejects.toMatchObject({ status: 409 });
  expect(f.commands).toHaveLength(1);
  expect(reopenedRecovery.read()?.working.title).toBe("Typed after reopening");
  expect(reopenedRecovery.read()?.pending).toEqual(originalCommand);

  await reopened.autosave();
  expect(f.commands[1]).toEqual(originalCommand);
  expect(f.commands[2]?.input.working?.title).toBe("Typed after reopening");
  expect(reopenedRecovery.read()).toBeNull();
  reopened.retire();
});

test("failed or abandoned reopens do not take recovery away from a completing explicit save", async () => {
  const f = reopenableFile();
  const revision = f.snapshot.saved.revision.id;
  const apiOpen = f.api.open;
  let acknowledge!: () => void;
  f.api.execute = async (command) => {
    f.commands.push(command);
    if (command.kind === "autosave") {
      await new Promise<void>((resolve) => (acknowledge = resolve));
      return {
        operationId: command.input.operationId,
        documentId: f.snapshot.saved.document.id,
        version: 1,
        baseRevisionId: revision,
        updatedAt: 2,
      };
    }
    const saved = structuredClone(f.snapshot.saved);
    saved.document.title = saved.revision.title = "My saved version";
    return { changed: true, detail: saved, commit: "checkpoint" };
  };

  const recovery = f.recover();
  const original = await FileEditorSession.open(f.api, recovery, () => {});
  original.update({ ...original.working, title: "My saved version" });
  const save = original.save();
  original.retire();

  f.api.open = async () => {
    throw new Error("Open failed");
  };
  await expect(FileEditorSession.open(f.api, f.recover(), () => {})).rejects.toThrow("Open failed");
  f.api.open = apiOpen;
  await expect(
    FileEditorSession.open(
      f.api,
      f.recover(),
      () => {},
      () => false,
    ),
  ).rejects.toMatchObject({
    name: "AbortError",
  });

  acknowledge();
  await save;
  expect(f.commands.map((command) => command.kind)).toEqual(["autosave", "save"]);
  expect(recovery.read()).toBeNull();
});

test.each([false, true])(
  "reopening refreshes the old response after acknowledgement with later input: %s",
  async (laterInput) => {
    const f = reopenableFile();
    const revision = f.snapshot.saved.revision.id;
    const recovery = f.recover();
    const original = await FileEditorSession.open(f.api, recovery, () => {});
    let acknowledge!: () => void;
    f.api.execute = async (command) => {
      await new Promise<void>((resolve) => (acknowledge = resolve));
      return {
        operationId: command.input.operationId,
        documentId: f.snapshot.saved.document.id,
        version: 1,
        baseRevisionId: revision,
        updatedAt: 2,
      };
    };
    original.update({ ...original.working, title: "Acknowledged while reopening" });
    const saving = original.autosave();
    if (laterInput) original.update({ ...original.working, title: "Typed after sending" });
    original.retire();

    let releaseOldView!: (snapshot: DocumentEditorSnapshot) => void;
    let opens = 0;
    f.api.open = async () => {
      if (++opens === 1) return new Promise<DocumentEditorSnapshot>((resolve) => (releaseOldView = resolve));
      const latest = structuredClone(f.snapshot);
      latest.draft.version = 1;
      latest.working.title = "Acknowledged while reopening";
      return latest;
    };
    const opening = FileEditorSession.open(f.api, f.recover(), () => {});
    acknowledge();
    await saving;
    expect(recovery.read()?.working.title).toBe(laterInput ? "Typed after sending" : undefined);
    releaseOldView(f.snapshot);
    const reopened = await opening;
    expect(opens).toBe(2);
    expect(reopened.working.title).toBe(laterInput ? "Typed after sending" : "Acknowledged while reopening");
    expect(reopened.uncertain).toBe(false);
    expect(reopened.conflict).toBe(false);
    expect(reopened.unsent).toBe(laterInput);
    reopened.retire();
  },
);

test.each([false, true])("reopening reconciles a checkpoint sent during the editor read", async (finishDuringRead) => {
  const f = reopenableFile();
  const revision = f.snapshot.saved.revision.id;
  const recovery = f.recover();
  const original = await FileEditorSession.open(f.api, recovery, () => {});
  let acknowledge!: () => void;
  let finishCheckpoint!: () => void;
  let sentCheckpoint!: () => void;
  const checkpointSent = new Promise<void>((resolve) => (sentCheckpoint = resolve));
  f.api.execute = async (command) => {
    f.commands.push(command);
    if (command.kind === "autosave") {
      await new Promise<void>((resolve) => (acknowledge = resolve));
      return {
        operationId: command.input.operationId,
        documentId: f.snapshot.saved.document.id,
        version: 1,
        baseRevisionId: revision,
        updatedAt: 2,
      };
    }
    await new Promise<void>((resolve) => {
      finishCheckpoint = resolve;
      sentCheckpoint();
    });
    const saved = structuredClone(f.snapshot.saved);
    const newRevision = crypto.randomUUID();
    saved.document.revision = saved.revision.number = 2;
    saved.document.revisionId = saved.revision.id = newRevision;
    saved.document.title = saved.revision.title = "My saved version";
    f.snapshot.saved = saved;
    f.snapshot.draft.baseRevisionId = f.snapshot.draft.savedRevisionId = newRevision;
    return { changed: true, detail: saved, commit: "checkpoint" };
  };
  original.update({ ...original.working, title: "My saved version" });
  const saving = original.save();
  original.retire();

  let releaseOldView!: (snapshot: DocumentEditorSnapshot) => void;
  let opens = 0;
  let releaseSecondRead!: (snapshot: DocumentEditorSnapshot) => void;
  let startedSecondRead!: () => void;
  const secondReadStarted = new Promise<void>((resolve) => (startedSecondRead = resolve));
  f.api.open = async () => {
    if (++opens === 1) return new Promise<DocumentEditorSnapshot>((resolve) => (releaseOldView = resolve));
    if (opens === 2 && finishDuringRead)
      return new Promise<DocumentEditorSnapshot>((resolve) => {
        releaseSecondRead = resolve;
        startedSecondRead();
      });
    const latest = structuredClone(f.snapshot);
    latest.draft.version = 1;
    latest.working.title = "My saved version";
    return latest;
  };
  const newer = f.recover();
  const opening = FileEditorSession.open(f.api, newer, () => {});
  acknowledge();
  await checkpointSent;
  const beforeCheckpoint = structuredClone(f.snapshot);
  releaseOldView(beforeCheckpoint);
  if (finishDuringRead) {
    await secondReadStarted;
    finishCheckpoint();
    await saving;
    releaseSecondRead(beforeCheckpoint);
    const reopened = await opening;
    expect(opens).toBe(3);
    expect(newer.read()).toBeNull();
    expect(reopened.snapshot.saved.document.revision).toBe(2);
    expect(reopened.uncertain).toBe(false);
    reopened.retire();
    return;
  }
  const reopened = await opening;
  expect(opens).toBe(2);
  expect(newer.read()?.pending).toEqual(f.commands[1]);
  expect(reopened.snapshot.draft.version).toBe(1);

  finishCheckpoint();
  await saving;
  expect(newer.read()?.pending).toEqual(f.commands[1]);
  expect(reopened.uncertain).toBe(true);
  reopened.retire();
});
