import { changeRuntimeSelection } from "../../shared/harness/runtime-selection.js";
import type { HarnessRuntimeView } from "../../shared/harness/contracts.js";
import { errorCode } from "../../shared/errors.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { HarnessCreationWorkspace } from "../contracts/harness.js";
import type { ComposerPort } from "../contracts/composer-ports.js";
import type { HarnessSnapshot } from "./api.js";

interface Selection {
  context: string;
  runtimeId?: string | null;
  creation: HarnessCreationWorkspace | null;
  running: boolean;
  managedId: string | null;
  native: { id: string; cwd?: string | null } | null;
}

/** Selects runtimes and keeps confirmed imports available when opening the conversation must be retried. */
export function createHarnessRuntimeSwitch(options: {
  t: Translate;
  read(): Selection;
  available(id: string): HarnessRuntimeView | undefined;
  capture(): () => boolean;
  sync(): void;
  close(): void;
  resolved(): void;
  composer: Pick<ComposerPort, "saveComposerDraft">;
  discoverCreation(id: string): Promise<HarnessRuntimeView>;
  readManaged(id: string): Promise<HarnessSnapshot>;
  selectManaged(id: string, runtimeId: string, revision: number): Promise<HarnessSnapshot>;
  importNative(threadId: string, runtimeId: string, confirmedId?: string): Promise<HarnessSnapshot>;
  remember(snapshot: HarnessSnapshot): void;
  adopt(id: string, snapshot: HarnessSnapshot): Promise<boolean>;
  selectNew(runtimeId: string): void;
}) {
  const { t } = options;
  let switchingId = "";
  const confirmedImports = new Map<string, HarnessSnapshot>();
  const sessionChanged = () => Error(t("sessionview.sessionChanged"));

  async function adoptNative(
    source: NonNullable<Selection["native"]>,
    target: HarnessRuntimeView,
    current: () => boolean,
  ) {
    const key = JSON.stringify([source.id, target.id]);
    let receipt: HarnessSnapshot;
    try {
      receipt = await options.importNative(source.id, target.id, confirmedImports.get(key)?.conversation.id);
    } catch (error) {
      if (errorCode(error) !== "workspaceUnavailable" || !source.cwd) throw error;
      throw Error(t("harness.errorSwitchWorkspaceUnavailable", { runtime: target.name, path: source.cwd }), {
        cause: error,
      });
    }
    confirmedImports.set(key, receipt);
    options.remember(receipt);
    if (!current()) throw sessionChanged();
    const id = `harness:${receipt.conversation.id}`;
    options.composer.saveComposerDraft(id);
    if (!(await options.adopt(id, receipt))) throw sessionChanged();
    confirmedImports.delete(key);
    return id;
  }

  async function choose(id: string) {
    const selection = options.read();
    if (id === selection.runtimeId) {
      options.close();
      return selection.context;
    }
    if (switchingId || selection.running) throw Error(t("harness.errorBusy"));
    const target = options.available(id);
    if (!target) throw Error(t("harness.errorNotFound"));
    const current = options.capture();
    switchingId = id;
    try {
      options.sync();
      options.composer.saveComposerDraft();
      const { creation, managedId, native } = selection;
      let adopted: string | null = null;
      if (creation) {
        const discovered = await options.discoverCreation(id);
        if (!current()) throw sessionChanged();
        if (creation.running || creation.sending) throw Error(t("harness.errorBusy"));
        const previous = creation.controls();
        creation.applyRuntimeSelection(
          changeRuntimeSelection(
            { runtimeId: previous.runtimeId || "", model: previous.model, effort: previous.effort },
            discovered,
          ),
          discovered,
        );
      } else if (managedId) {
        const before = await options.readManaged(managedId);
        if (!current()) throw sessionChanged();
        options.remember(await options.selectManaged(managedId, id, before.conversation.revision));
      } else if (native) adopted = await adoptNative(native, target, current);
      else options.selectNew(id);
      const displayed = options.read().context;
      if (adopted ? adopted !== displayed : !current()) throw sessionChanged();
      options.resolved();
      options.close();
      return displayed;
    } finally {
      switchingId = "";
      options.sync();
    }
  }

  return {
    choose,
    switchingId: () => switchingId,
    forget(id: string) {
      for (const [key, snapshot] of confirmedImports) if (snapshot.conversation.id === id) confirmedImports.delete(key);
    },
    destroy() {
      confirmedImports.clear();
    },
  };
}
