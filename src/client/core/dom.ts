import type { SelectedElement } from "./dom-elements.js";

export function findElement<S extends string>(selector: S, root?: ParentNode | null): SelectedElement<S> | null {
  const scope = arguments.length > 1 ? root : document;
  return (scope?.querySelector(selector) as SelectedElement<S> | null | undefined) ?? null;
}

export function requireElement<S extends string>(selector: S, root: ParentNode | null = document): SelectedElement<S> {
  const element = findElement(selector, root);
  if (!element) throw new Error(`Required interface element is missing: ${selector}`);
  return element;
}

export function findElements<S extends string>(selector: S, root?: ParentNode | null): Array<SelectedElement<S>> {
  const scope = arguments.length > 1 ? root : document;
  return scope ? (Array.from(scope.querySelectorAll(selector)) as Array<SelectedElement<S>>) : [];
}

export function closestElement<S extends string>(
  selector: S,
  target: EventTarget | null | undefined,
): SelectedElement<S> | null {
  if (
    !target ||
    !("nodeType" in target) ||
    target.nodeType !== 1 ||
    !("closest" in target) ||
    typeof target.closest !== "function"
  )
    return null;
  return target.closest(selector) as SelectedElement<S> | null;
}

export function isInputElement(element: Element): element is HTMLInputElement {
  return element.localName === "input";
}
