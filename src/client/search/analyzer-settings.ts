import type { Translate } from "../../shared/i18n/messages.js";
import type { AnalyzerPackage } from "../../shared/search/contracts.js";
import { escapeHtml as e } from "../../shared/html.js";
import { setMessageHtml } from "../i18n/index.js";
import { bindSearchApi, SearchRequestError, type AnalyzerReview } from "./api.js";
import { bindSearchSubmit, searchValue as value, type RunSearchAction } from "./form-fields.js";

async function analyzerFile(file: File) {
  if (file.size > 2 * 1024 * 1024) throw new SearchRequestError("limit");
  if (!file.name.toLowerCase().endsWith(".zip")) {
    const content: unknown = JSON.parse(await file.text());
    return { kind: "json", name: file.name, content };
  }
  const content = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
  return { kind: "zip", name: file.name, content };
}

function downloadAnalyzer(descriptor: AnalyzerPackage) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(descriptor, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = descriptor.id + "-" + descriptor.version + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function bindSearchAnalyzerSettings(
  host: HTMLElement,
  t: Translate,
  signal: AbortSignal,
  { run, reload }: { run: RunSearchAction; reload(): Promise<void> },
) {
  const api = bindSearchApi(signal);
  const target = host.querySelector<HTMLElement>("[data-analyzer-review]")!;
  async function reviewPackage(body: unknown) {
    if (signal.aborted) return;
    const review = await api<AnalyzerReview>("/analyzers/review", "POST", body);
    if (signal.aborted) return;
    setMessageHtml(
      target,
      `<article class="publish-object"><h3>${e(t("search.reviewPack"))}</h3><p>${e(t("search.recipeHint"))}</p><pre data-i18n-ignore>${e(JSON.stringify(review.origin, null, 2))}</pre>${review.packages.map((p) => `<p data-i18n-ignore><strong>${e(p.name)}</strong> · ${e(p.id)}@${e(p.version)} · ${e(p.languages.join(", "))}</p>`).join("")}<button class="wb-button" type="button" data-analyzer-install>${e(t("search.installPack"))}</button></article>`,
    );
    target.querySelector<HTMLButtonElement>("[data-analyzer-install]")!.onclick = () =>
      void run(async () => {
        await api("/analyzers/install", "POST", { digest: review.digest });
        if (signal.aborted) return;
        target.replaceChildren();
        await reload();
      });
  }
  for (const button of host.querySelectorAll<HTMLButtonElement>("[data-analyzer-export]"))
    button.onclick = () =>
      void run(async () => {
        const descriptor = await api<AnalyzerPackage>(
          "/analyzers/export?" + new URLSearchParams({ reference: button.dataset.analyzerExport! }),
        );
        if (!signal.aborted) downloadAnalyzer(descriptor);
      });
  host.querySelector<HTMLInputElement>("[data-analyzer-file]")!.onchange = (event) => {
    const file = (event.currentTarget as HTMLInputElement).files?.[0];
    if (file) void run(async () => reviewPackage(await analyzerFile(file)));
  };
  bindSearchSubmit(host.querySelector<HTMLFormElement>("[data-analyzer-github]")!, run, async (form) => {
    await reviewPackage({
      kind: "github",
      repository: value(form, "repository"),
      ...(value(form, "ref") ? { ref: value(form, "ref") } : {}),
      root: value(form, "root"),
    });
  });
}
