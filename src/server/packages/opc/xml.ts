import { XMLSerializer, type Document, type Element, type Node } from "@xmldom/xmldom";
import { BoundedXmlBudget, DEFAULT_XML_LIMITS, type XmlLimits } from "../../../shared/packages/bounded-xml.js";
import { XmlInputError } from "../../../shared/packages/xml-errors.js";
import { OpcError } from "./errors.js";

export {
  DEFAULT_XML_LIMITS,
  type XmlLimits,
  type XmlDocument,
  type XmlElement,
} from "../../../shared/packages/bounded-xml.js";

function readOpc<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof XmlInputError) throw new OpcError(error.code);
    throw error;
  }
}

export class XmlBudget {
  private readonly budget: BoundedXmlBudget;
  readonly limits: Readonly<XmlLimits>;
  constructor(limits: XmlLimits = DEFAULT_XML_LIMITS) {
    this.budget = readOpc(() => new BoundedXmlBudget(limits));
    this.limits = this.budget.limits;
  }
  read(key: string, bytes: Uint8Array) {
    return readOpc(() => this.budget.read(key, bytes));
  }
}

export function xmlChildren(parent: Node, namespace: string, localName: string): Element[] {
  return Array.from(parent.childNodes).filter(
    (node): node is Element =>
      node.nodeType === 1 && (node as Element).namespaceURI === namespace && (node as Element).localName === localName,
  );
}
export const xmlDescendants = (parent: Document | Element, namespace: string, localName: string): Element[] =>
  Array.from(parent.getElementsByTagNameNS(namespace, localName));

/** Edited parts are UTF-8 regardless of the original part's UTF-8/UTF-16 declaration. */
export function serializeXml(document: Document): Uint8Array {
  const text = new XMLSerializer()
    .serializeToString(document)
    .replace(/^(<\?xml\s[^?]*\bencoding\s*=\s*['"])[^'"]+(['"])/i, "$1UTF-8$2");
  return new TextEncoder().encode(text);
}
