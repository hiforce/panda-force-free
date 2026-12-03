import type { Translate } from "../../shared/i18n/messages.js";
import { isRecord } from "../../shared/records.js";
const OWNER = Symbol.for("PandaForce.messageBindingOwner");
const bindingAttribute = "data-pf-message";
const attributeNames = ["title", "placeholder", "aria-label", "data-tooltip"];

export type MessageValues = Record<string, unknown>;
export type BindingRoot = ParentNode & Partial<Pick<Element, "matches">>;
export type MessageTarget = Element | null | undefined;

type BoundMessage = { id: string; values?: MessageValues };
type BoundElement = Element & { [OWNER]?: { clear(name: string): void } };

// DOM bindings are reconstructed from HTML and can name registered plugin messages.
export function translateBinding(translate: Translate, id: string, values?: MessageValues) {
  const dynamic: (id: string, values?: MessageValues) => string = translate as (
    id: string,
    values?: MessageValues,
  ) => string;
  return dynamic(id, values);
}

function markBinding(element: Element, fields: Map<string, BoundMessage>) {
  const target: BoundElement = element;
  target[OWNER] = {
    clear(name) {
      fields.delete(name);
      element.removeAttribute(name === "text" ? bindingAttribute : "data-pf-" + name);
    },
  };
}

export function createMessageBindings(i18n: { t: Translate; subscribe(listener: () => void): () => void }) {
  const state = new WeakMap<Element, Map<string, BoundMessage>>();
  const references = new Set<WeakRef<Element>>();
  const collected = new FinalizationRegistry<WeakRef<Element>>((reference) => references.delete(reference));
  function remember(element: MessageTarget, slot: string, id: string, values?: MessageValues) {
    if (!element) return;
    let fields = state.get(element);
    if (!fields) {
      fields = new Map();
      state.set(element, fields);
      const reference = new WeakRef(element);
      references.add(reference);
      collected.register(element, reference, reference);
    }
    markBinding(element, fields);
    fields.set(slot, { id, values });
    const value = translateBinding(i18n.t, id, values);
    if (slot === "text") element.textContent = value;
    else element.setAttribute(slot, value);
  }
  const text = (element: MessageTarget, id: string, values?: MessageValues) => remember(element, "text", id, values);
  const attribute = (element: MessageTarget, name: string, id: string, values?: MessageValues) =>
    remember(element, name, id, values);
  function bind(root: BindingRoot | null | undefined) {
    if (!root?.querySelectorAll) return;
    const selector = [bindingAttribute, ...attributeNames.map((name) => "data-pf-" + name)]
      .map((name) => `[${name}]`)
      .join(",");
    const elements = [...root.querySelectorAll(selector)];
    if (root.matches?.(selector) && root.nodeType === 1) elements.unshift(root as Element);
    for (const element of elements) {
      let values: MessageValues | undefined;
      try {
        const parsed: unknown = JSON.parse(element.getAttribute("data-pf-values") || "{}");
        if (isRecord(parsed)) values = parsed;
      } catch {}
      const textId = element.getAttribute(bindingAttribute);
      if (textId !== null && !state.get(element)?.has("text")) text(element, textId, values);
      for (const name of attributeNames) {
        const id = element.getAttribute("data-pf-" + name);
        if (id !== null && !state.get(element)?.has(name)) attribute(element, name, id, values);
      }
    }
  }
  const refresh = () => {
    for (const reference of references) {
      const element = reference.deref();
      if (!element) {
        references.delete(reference);
        continue;
      }
      if (!element.isConnected) continue;
      for (const [slot, { id, values }] of state.get(element) || []) {
        const value = translateBinding(i18n.t, id, values);
        if (slot === "text") element.textContent = value;
        else element.setAttribute(slot, value);
      }
    }
  };
  const unsubscribe = i18n.subscribe(refresh);
  return Object.freeze({
    text,
    attribute,
    bind,
    refresh,
    disconnect() {
      unsubscribe();
      for (const reference of references) collected.unregister(reference);
      references.clear();
    },
  });
}

export function clearMessageBinding(element: BoundElement | null | undefined, slot = "text") {
  element?.[OWNER]?.clear(slot);
}

export function setOpaqueText<T>(element: MessageTarget, value: T): T {
  clearMessageBinding(element, "text");
  if (element) element.textContent = value == null ? "" : String(value);
  return value;
}

export function setOpaqueAttribute<T>(element: MessageTarget, name: string, value: T): T {
  clearMessageBinding(element, name);
  element?.setAttribute(name, String(value));
  return value;
}
