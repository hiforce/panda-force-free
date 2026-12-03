import { executorCredentialTarget } from "../../shared/creation/media-executors.js";
import type {
  CreationMediaExecutor,
  CreationMediaKind,
  ExecutorCategory,
} from "../../shared/creation/media-executors.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { localizeText } from "../i18n/index.js";
import { executorCategory, providerName, type ExecutorCatalog } from "./executor-catalog.js";
import type { ExecutorBrand } from "./executor-brands.js";
import type { createExecutorCredentialDialog } from "./executor-credential-dialog.js";
import { createExecutorPicker } from "./executor-picker.js";

interface ExecutorFormOptions {
  form: HTMLFormElement;
  t: Translate;
  catalog: ExecutorCatalog;
  category: ExecutorCategory;
  kind?: CreationMediaKind;
  existing?: CreationMediaExecutor;
  signal: AbortSignal;
  isBusy(): boolean;
  credentialEditor: ReturnType<typeof createExecutorCredentialDialog>;
}

function option(value: string, label: string) {
  const element = document.createElement("option");
  element.value = value;
  element.textContent = label;
  return element;
}

export function createExecutorFormFields({
  form,
  t,
  catalog,
  category,
  kind,
  existing,
  signal,
  isBusy,
  credentialEditor,
}: ExecutorFormOptions) {
  const provider = form.querySelector<HTMLSelectElement>('[name="provider"]')!;
  const providerPicker = createExecutorPicker(provider);
  signal.addEventListener("abort", providerPicker.close, { once: true });
  const providerBrands = new Map<string, ExecutorBrand>();
  const model = form.querySelector<HTMLSelectElement>('[name="model"]')!;
  const credential = form.querySelector<HTMLSelectElement>('[name="credentialId"]')!;
  const addCredential = form.querySelector<HTMLButtonElement>("[data-add-credential]")!;
  const displayName = form.querySelector<HTMLInputElement>('[name="displayName"]')!;
  const providerLabel = form.querySelector<HTMLElement>("[data-executor-provider-field] span")!;
  const fields = form.querySelector<HTMLElement>("[data-executor-options]")!;

  const credentials = form.querySelector<HTMLElement>("[data-executor-credentials]")!;
  const unavailable = form.querySelector<HTMLElement>("[data-executor-unavailable]")!;
  const useNotice = form.querySelector<HTMLElement>("[data-executor-use]")!;
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
  const status = form.querySelector<HTMLElement>("[data-media-config-status]")!;
  const supplier = executorCredentialTarget;
  const canKeepLegacy = !!existing && !existing.credentialId;

  function availablePresets() {
    return catalog.presets.filter(
      (preset) =>
        executorCategory(preset.kind, preset) === category &&
        (!kind || preset.kind === kind) &&
        (!existing || preset.id === existing.preset),
    );
  }

  function selectedPreset() {
    return availablePresets().find(
      (item) => supplier(item) === provider.value && item.models.some((value) => value.id === model.value),
    );
  }

  function syncSubmit() {
    submit.disabled = isBusy() || !selectedPreset() || !credential.value;
  }

  function showCredentials(previous = credential.value) {
    const choices = (catalog.credentials ?? []).filter((item) => item.target === provider.value);
    const placeholder = option(
      "",
      t(choices.length || canKeepLegacy ? "creation.credentialChoose" : "creation.credentialNoOptions"),
    );
    credential.replaceChildren(
      placeholder,
      ...(canKeepLegacy ? [option("legacy", t("creation.credentialKeepLinked"))] : []),
      ...choices.map((item) => option(item.id, item.name)),
    );
    if ([...credential.options].some((item) => item.value && item.value === previous)) credential.value = previous;
    else if (!existing && choices.length === 1) credential.value = choices[0]!.id;
    credentials.hidden = !provider.value;
    credential.disabled = isBusy() || credentials.hidden || (!choices.length && !canKeepLegacy);
    addCredential.disabled = isBusy() || credentials.hidden;
    syncSubmit();
  }

  function showModels(previous = "") {
    const models = new Map(
      availablePresets()
        .filter((preset) => supplier(preset) === provider.value)
        .flatMap((preset) => preset.models)
        .map((entry) => [entry.id, entry.name]),
    );
    model.replaceChildren(
      option("", t(provider.value ? "creation.executorChooseModel" : "creation.executorChooseProviderFirst")),
      ...[...models].map(([value, label]) => option(value, label)),
    );
    model.value = models.has(previous) ? previous : models.size === 1 ? models.keys().next().value! : "";
    model.disabled = isBusy() || models.size === 0;
    providerPicker.update(providerLabel.textContent ?? "", providerBrands);
    showCredentials();
  }

  function showProviders(previousProvider = "", previousModel = "") {
    const available = availablePresets();
    const choices = new Map(available.map((preset) => [supplier(preset), providerName(t, preset)]));
    providerBrands.clear();
    for (const preset of available) providerBrands.set(supplier(preset), preset.provider ?? "cli");
    const isCli = category === "cli";
    useNotice.hidden = category !== "audio" && category !== "text";
    localizeText(providerLabel, isCli ? "creation.executorCliPackage" : "creation.mediaProvider", {}, t);
    const placeholder = option("", t(isCli ? "creation.executorChooseCli" : "creation.executorChooseProvider"));
    placeholder.hidden = true;
    provider.replaceChildren(placeholder, ...[...choices].map(([value, label]) => option(value, label)));
    if (category === "image" && !existing && choices.size) {
      const midjourney = option("midjourney", t("creation.executorMidjourneyUnavailable"));
      midjourney.disabled = true;
      provider.append(midjourney);
      providerBrands.set(midjourney.value, "midjourney");
    }
    provider.value = choices.has(previousProvider)
      ? previousProvider
      : category === "image" && choices.has("openai")
        ? "openai"
        : choices.size === 1
          ? choices.keys().next().value!
          : "";
    fields.hidden = choices.size === 0;
    provider.disabled = fields.hidden === true || !!existing;
    unavailable.hidden = !category || choices.size > 0;
    if (!unavailable.hidden)
      localizeText(unavailable, isCli ? "creation.executorNoCli" : "creation.executorNoProviders", {}, t);
    showModels(previousModel);
  }

  function clearInput() {
    credential.value = "";
    status.hidden = true;
  }

  provider.onchange = () => {
    clearInput();
    showModels();
  };
  model.onchange = () => {
    status.hidden = true;
    syncSubmit();
  };
  credential.onchange = () => {
    status.hidden = true;
    syncSubmit();
  };
  addCredential.onclick = () => {
    credentialEditor.open({
      opener: addCredential,
      presets: availablePresets().filter((preset) => supplier(preset) === provider.value),
      target: provider.value,
      saved: (saved) => {
        catalog = {
          ...catalog,
          credentials: [...(catalog.credentials ?? []).filter((item) => item.id !== saved.id), saved],
        };
        status.hidden = true;
        showCredentials(saved.id);
      },
    });
  };

  return {
    addCredential,
    credential,
    model,
    displayName,
    status,
    selectedPreset,
    showProviders,
    showCredentials,
    chooseCategory(next: ExecutorCategory) {
      providerPicker.close();
      category = next;
      clearInput();
    },
    updateCatalog(value: ExecutorCatalog) {
      catalog = value;
      showProviders(provider.value, model.value);
    },
    disable() {
      provider.disabled = model.disabled = submit.disabled = true;
      providerPicker.update(providerLabel.textContent ?? "", providerBrands);
      addCredential.disabled = credential.disabled = displayName.readOnly = true;
    },
    restore() {
      displayName.readOnly = false;
      provider.disabled = fields.hidden === true || !!existing;
      showModels(model.value);
    },
  };
}
