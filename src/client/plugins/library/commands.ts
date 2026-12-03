import type { Translate } from "../../../shared/i18n/messages.js";
import type {
  TemplateDefinition,
  TemplateDraft,
  TemplateDraftPreview,
  TemplateRelease,
} from "../../../shared/plugins/library.js";
import type { PluginInstallReview } from "../../../shared/plugins/registry.js";
import { pluginApi, PluginApiError } from "../api.js";
import { templateLibraryApi as api } from "./api.js";
import { downloadTemplateLibraryArchive, readTemplateLibraryArchive } from "./archive.js";
import type { TemplateLibraryEditor } from "./editor.js";

export type LibraryOpening = () => boolean;
export type LibraryTask = (active: LibraryOpening) => Promise<void>;
export type LibraryApproval = "sample" | "release";

interface LibrarySelection {
  draft: TemplateDraft | null;
  release: TemplateRelease | null;
  editor: Pick<TemplateLibraryEditor, "value" | "selectedFixture"> | null;
  preview: TemplateDraftPreview | null;
}

interface LibraryCommandPorts {
  selection(): LibrarySelection;
  install(definition: TemplateDefinition, draft: TemplateDraft | null, release?: TemplateRelease): void;
  removeSelection(): void;
  refresh(active: LibraryOpening): Promise<void>;
  validateView(draft: TemplateDraft): void;
  notice(text: string): void;
  showPreview(draft: TemplateDraft, fixtureId: string): Promise<void>;
  nextVersion(): string;
  showApproval(kind: LibraryApproval, review: PluginInstallReview, approve: () => void): void;
  clearApproval(): void;
  run(task: LibraryTask): Promise<void>;
}

type Command = (button: HTMLButtonElement, active: LibraryOpening) => Promise<void>;

/** Each command captures the selected draft or release before crossing an asynchronous boundary. */
export function createTemplateLibraryCommands(t: Translate, ports: LibraryCommandPorts) {
  async function installDraft(result: { draft: TemplateDraft }, active: LibraryOpening) {
    if (!active()) return;
    ports.install(result.draft.definition, result.draft);
    await ports.refresh(active);
  }

  async function reviewPackage(kind: LibraryApproval, active: LibraryOpening) {
    const { draft, editor } = ports.selection();
    if (!draft || !editor) return;
    const fixture = editor.selectedFixture;
    const review = await pluginApi.review(draft.definition.package);
    if (!active()) return;
    ports.showApproval(kind, review, () => {
      if (!active()) return;
      void ports.run(async (submitted) => {
        if (kind === "sample") {
          await pluginApi.install(draft.definition.package, review);
          if (!submitted()) return;
          ports.clearApproval();
          await ports.showPreview(draft, fixture);
          if (submitted()) ports.notice(t("plugins.sampleThemeReviewed"));
        } else {
          const result = await api.publish(draft, review);
          if (!submitted()) return;
          ports.install(result.release.definition, null, result.release);
          await ports.refresh(submitted);
          if (submitted()) ports.notice(t("plugins.libraryPublishedState"));
        }
      });
    });
    ports.notice(t("plugins.readyForReview"));
  }

  const handlers: Record<string, Command> = {
    refresh: (_button, active) => ports.refresh(active),
    async select(button, active) {
      const result = await api.detail(button.dataset.id!);
      if (active()) ports.install(result.draft.definition, result.draft);
    },
    async release(button, active) {
      const result = await api.release(button.dataset.id!, button.dataset.version!);
      if (active()) ports.install(result.release.definition, null, result.release);
    },
    async save(_button, active) {
      const { draft, editor } = ports.selection();
      if (!editor) return;
      const definition = await editor.value();
      if (active()) await installDraft(await api.save(definition, draft), active);
    },
    async preview(_button, active) {
      const { draft, editor } = ports.selection();
      if (!draft || !editor) return;
      await ports.showPreview(draft, editor.selectedFixture);
      if (active()) ports.notice("");
    },
    "review-sample": (_button, active) => reviewPackage("sample", active),
    async baseline(_button, active) {
      const { draft, preview } = ports.selection();
      if (!draft || !preview) return;
      if (preview.definitionDigest !== draft.digest || preview.draftRevision !== draft.revision)
        throw new PluginApiError(409, { messageId: "plugins.libraryConflict" });
      await installDraft(await api.baseline(draft, preview.fixtureId, preview.actualDigest!), active);
    },
    async validate(_button, active) {
      const { draft, preview, editor } = ports.selection();
      if (!draft || !editor) return;
      const result = await api.validate(draft);
      if (!active()) return;
      ports.validateView(result.draft);
      if (preview) await ports.showPreview(result.draft, editor.selectedFixture);
      if (active()) await ports.refresh(active);
    },
    async fork(_button, active) {
      const { release, draft } = ports.selection();
      const version = ports.nextVersion();
      if (release) await installDraft(await api.forkRelease(release.id, release.version, version), active);
      else if (draft) await installDraft(await api.fork(draft, version), active);
    },
    review: (_button, active) => reviewPackage("release", active),
    async export(_button, active) {
      const { release, editor } = ports.selection();
      const definition = release?.definition ?? (await editor?.value());
      if (!definition || !active()) return;
      downloadTemplateLibraryArchive(definition, release);
      ports.notice("");
    },
    async "confirm-delete"(_button, active) {
      const { draft } = ports.selection();
      if (!draft) return;
      await api.remove(draft);
      if (!active()) return;
      ports.removeSelection();
      await ports.refresh(active);
    },
  };
  return {
    async execute(name: string, button: HTMLButtonElement, active: LibraryOpening) {
      if (Object.hasOwn(handlers, name)) await handlers[name]!(button, active);
    },
    async importFile(file: File, active: LibraryOpening) {
      const definition = await readTemplateLibraryArchive(file);
      if (active()) await installDraft(await api.save(definition, null), active);
    },
  };
}
