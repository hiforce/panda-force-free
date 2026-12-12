import {
  connectorActions,
  connectorCapabilities,
  connectorLocales,
  type ConnectorAction,
  type ConnectorCapability,
  type ConnectorChoice,
  type ConnectorField,
  type ConnectorLocalizedText,
  type ConnectorTypeView,
} from "../../shared/connectors/contracts.js";
import { isRecord } from "../../shared/records.js";
import { SystemPluginCatalog, systemPluginCatalog, type SystemPluginDefinition } from "../plugins/system-catalog.js";
import type { ConnectorAdapterFactory, SystemConnectorAdapter } from "./ports.js";

const identity = /^[a-z][a-zA-Z0-9]{0,63}$/;
const reserved = new Set(["constructor", "prototype", "__proto__"]);
const validActions = new Set<string>(connectorActions);
const validCapabilities = new Set<string>(connectorCapabilities);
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
    connectorLocales.map((locale) => {
      if (!Object.hasOwn(value, locale)) invalid();
      return [locale, text(value[locale], 800)];
    }),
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
    reserved.has(id) ||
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

function normalizeCapabilities(capabilities: readonly ConnectorCapability[] | undefined): ConnectorCapability[] {
  if (!capabilities?.length) return [];
  const normalized = [...capabilities];
  if (
    new Set(normalized).size !== normalized.length ||
    normalized.some((capability) => !validCapabilities.has(capability))
  )
    invalid();
  return normalized;
}

function resolveEffectiveCapabilities(
  declared: unknown,
  adapter: Pick<SystemConnectorAdapter, "capabilities"> | undefined,
  actions: readonly ConnectorAction[] | undefined,
): ConnectorCapability[] {
  const base = adapter ? normalizeCapabilities(adapter.capabilities) : [...connectorCapabilities];
  const supported = base.filter(
    (capability) =>
      capability !== "project-git-checkout" ||
      (declared !== undefined
        ? actions === undefined || actions.includes("checkout-project-code")
        : Boolean(actions?.includes("checkout-project-code"))),
  );
  if (declared === undefined) return supported;
  if (!Array.isArray(declared) || declared.length > connectorCapabilities.length) invalid();
  const allowed = new Set<string>(supported);
  const selected: ConnectorCapability[] = [];
  for (const item of declared) {
    if (typeof item !== "string" || !validCapabilities.has(item) || !allowed.has(item)) invalid();
    selected.push(item as ConnectorCapability);
  }
  if (new Set(selected).size !== selected.length) invalid();
  return selected;
}

export function connectorTypeView(
  plugin: SystemPluginDefinition,
  adapter?: Pick<SystemConnectorAdapter, "capabilities" | "supportedActions">,
): ConnectorTypeView {
  if (plugin.typeId.length > 57 || reserved.has(plugin.typeId)) invalid();
  const { data } = plugin;
  exact(data as Record<string, unknown>, ["title", "description", "fields", "actions", "capabilities", "summaryField"]);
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
  const permittedActions = adapter ? new Set<string>(adapter.supportedActions ?? []) : validActions;
  let actions: ConnectorAction[] | undefined;
  if (data.actions !== undefined) {
    if (
      !Array.isArray(data.actions) ||
      !data.actions.length ||
      data.actions.length > connectorActions.length ||
      new Set(data.actions).size !== data.actions.length ||
      data.actions.some(
        (action) => typeof action !== "string" || !validActions.has(action) || !permittedActions.has(action),
      )
    )
      invalid();
    actions = [...(data.actions as ConnectorAction[])];
  }
  let summaryField: string | undefined;
  if (data.summaryField !== undefined) {
    const candidate = text(data.summaryField, 64);
    const matched = fields.find((item) => item.id === candidate);
    if (!matched || matched.group !== "settings") invalid();
    summaryField = candidate;
  } else {
    summaryField = fields.find(
      (item) => item.group === "settings" && !item.when && (item.kind === "url" || item.kind === "text"),
    )?.id;
  }
  const capabilities = resolveEffectiveCapabilities(data.capabilities, adapter, actions);
  return {
    id: plugin.typeId,
    revision: plugin.revision,
    title: localized(data.title),
    description: localized(data.description),
    fields,
    ...(actions ? { actions } : {}),
    capabilities,
    ...(summaryField ? { summaryField } : {}),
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
        (plugin: SystemPluginDefinition) => {
          const adapter = factory(plugin);
          return { view: connectorTypeView(plugin, adapter), adapter };
        },
      ]),
    ),
  );
}
