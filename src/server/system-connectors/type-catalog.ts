import {
  connectorLocales,
  type ConnectorChoice,
  type ConnectorField,
  type ConnectorLocalizedText,
  type ConnectorTypeView,
} from "../../shared/connectors/contracts.js";
import { isRecord } from "../../shared/records.js";
import { SystemPluginCatalog, systemPluginCatalog, type SystemPluginDefinition } from "../plugins/system-catalog.js";
import type { ConnectorAdapterFactory, SystemConnectorAdapter } from "./ports.js";

const identity = /^[a-z][a-zA-Z0-9]{0,63}$/;
function invalid(): never {
  throw new Error("Invalid connector plugin definition");
}
function exact(value: Record<string, unknown>, keys: string[]) {
  if (Object.keys(value).some((key) => !keys.includes(key))) invalid();
}
function text(value: unknown, length = 120): string {
  if (typeof value !== "string" || !value.trim() || value.length > length || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value))
    invalid();
  return value;
}
function localized(value: unknown): ConnectorLocalizedText {
  if (!isRecord(value) || Object.keys(value).length !== connectorLocales.length) invalid();
  return Object.fromEntries(
    connectorLocales.map((locale) => [locale, text(value[locale], 800)]),
  ) as ConnectorLocalizedText;
}
function field(value: unknown): ConnectorField {
  if (!isRecord(value)) invalid();
  exact(value, ["id", "label", "group", "kind", "required", "options", "when", "hint"]);
  const id = text(value.id, 64),
    group = value.group,
    kind = value.kind;
  if (
    !identity.test(id) ||
    ["constructor", "prototype"].includes(id) ||
    (group !== "settings" && group !== "credentials") ||
    (kind !== "text" && kind !== "url" && kind !== "password" && kind !== "multiline" && kind !== "select") ||
    typeof value.required !== "boolean" ||
    (group === "credentials" && kind !== "password" && kind !== "multiline") ||
    (group === "settings" && kind === "password")
  )
    invalid();
  let options: ConnectorChoice[] | undefined;
  if (kind === "select") {
    if (!Array.isArray(value.options) || !value.options.length || value.options.length > 32) invalid();
    options = value.options.map((option) => {
      if (!isRecord(option)) invalid();
      exact(option, ["value", "label"]);
      return { value: text(option.value, 64), label: localized(option.label) };
    });
    if (new Set(options.map((option) => option.value)).size !== options.length) invalid();
  } else if (value.options !== undefined) invalid();
  let when: ConnectorField["when"];
  if (value.when !== undefined) {
    if (!isRecord(value.when)) invalid();
    exact(value.when, ["field", "equals"]);
    when = { field: text(value.when.field, 64), equals: text(value.when.equals, 64) };
  }
  return {
    id,
    group,
    kind,
    label: localized(value.label),
    required: value.required,
    ...(options ? { options } : {}),
    ...(when ? { when } : {}),
    ...(value.hint !== undefined ? { hint: localized(value.hint) } : {}),
  };
}

export function connectorTypeView(plugin: SystemPluginDefinition): ConnectorTypeView {
  if (plugin.typeId.length > 57) invalid();
  const { data } = plugin;
  exact(data as Record<string, unknown>, ["title", "description", "fields", "actions"]);
  if (!Array.isArray(data.fields) || !data.fields.length || data.fields.length > 32) invalid();
  const fields = data.fields.map(field);
  if (new Set(fields.map(({ id }) => id)).size !== fields.length) invalid();
  if (!fields.some(({ group }) => group === "credentials")) invalid();
  for (const item of fields) {
    if (!item.when) continue;
    const selector = fields.find((candidate) => candidate.id === item.when?.field);
    if (
      selector?.group !== "settings" ||
      selector.kind !== "select" ||
      selector.when ||
      !selector.options?.some((option) => option.value === item.when?.equals)
    )
      invalid();
  }
  const actions = data.actions;
  if (
    actions !== undefined &&
    (plugin.adapterId !== "git-repository" ||
      !Array.isArray(actions) ||
      !actions.length ||
      actions.length > 3 ||
      new Set(actions).size !== actions.length ||
      actions.some(
        (action) =>
          action !== "observe-ssh-host-key" && action !== "bind-git-workspace" && action !== "checkout-project-code",
      ))
  )
    invalid();
  return {
    id: plugin.typeId,
    revision: plugin.revision,
    title: localized(data.title),
    description: localized(data.description),
    fields,
    ...(actions === undefined ? {} : { actions: actions as ConnectorTypeView["actions"] }),
  };
}
export interface InstalledConnectorType {
  view: ConnectorTypeView;
  adapter: SystemConnectorAdapter;
}
export function installedConnectorTypes(
  adapters: ReadonlyMap<string, ConnectorAdapterFactory>,
  catalog: SystemPluginCatalog = systemPluginCatalog(),
): InstalledConnectorType[] {
  return catalog.bind(
    "connector",
    new Map(
      Array.from(adapters, ([id, factory]) => [
        id,
        (plugin: SystemPluginDefinition) => ({ view: connectorTypeView(plugin), adapter: factory(plugin) }),
      ]),
    ),
  );
}
