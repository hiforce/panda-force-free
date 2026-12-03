import { DOMParser, type Document, type Element, type Node } from "@xmldom/xmldom";
import { XmlInputError, xmlAssert } from "./xml-errors.js";
import { scanXmlBudget } from "./xml-scan.js";

export type XmlDocument = Document;
export type XmlElement = Element;
export interface XmlLimits {
  partBytes: number;
  totalBytes: number;
  nodes: number;
  partNodes: number;
  depth: number;
  attributes: number;
}
export const DEFAULT_XML_LIMITS: Readonly<XmlLimits> = Object.freeze({
  partBytes: 4 * 1024 * 1024,
  totalBytes: 32 * 1024 * 1024,
  nodes: 1_000_000,
  partNodes: 100_000,
  depth: 128,
  attributes: 128,
});

function decode(bytes: Uint8Array) {
  const utf16le = (bytes[0] === 255 && bytes[1] === 254) || (bytes[0] === 60 && bytes[1] === 0),
    utf16be = (bytes[0] === 254 && bytes[1] === 255) || (bytes[0] === 0 && bytes[1] === 60),
    encoding = utf16le ? "utf-16le" : utf16be ? "utf-16be" : "utf-8";
  let text: string;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new XmlInputError("invalidXml");
  }
  const declared = /^<\?xml\s[^?]*\bencoding\s*=\s*['"]([^'"]+)['"]/i.exec(text)?.[1]?.toLowerCase();
  xmlAssert(
    !declared || (encoding === "utf-8" ? declared === "utf-8" : declared === "utf-16" || declared === encoding),
    "unsupportedXmlEncoding",
  );
  return text;
}

/** One collection owns the parsing budget and exposes detached DOMs to callers. */
export class BoundedXmlBudget {
  private bytes = 0;
  private nodes = 0;
  private cache = new Map<string, Document>();
  readonly limits: Readonly<XmlLimits>;
  constructor(limits: XmlLimits = DEFAULT_XML_LIMITS) {
    xmlAssert(
      Object.keys(limits).length === Object.keys(DEFAULT_XML_LIMITS).length &&
        Object.keys(DEFAULT_XML_LIMITS).every((key) => {
          const n = limits[key as keyof XmlLimits];
          return Number.isSafeInteger(n) && n > 0;
        }),
      "xmlLimitExceeded",
    );
    this.limits = Object.freeze({ ...limits });
  }
  read(key: string, bytes: Uint8Array): Document {
    const cached = this.cache.get(key);
    if (cached) return cached.cloneNode(true) as Document;
    xmlAssert(
      bytes.length <= this.limits.partBytes && this.bytes + bytes.length <= this.limits.totalBytes,
      "xmlLimitExceeded",
    );
    this.bytes += bytes.length;
    const text = decode(bytes);
    scanXmlBudget(text, { ...this.limits, nodes: Math.min(this.limits.partNodes, this.limits.nodes - this.nodes) });
    let document: Document;
    try {
      document = new DOMParser({
        onError: () => {
          throw new XmlInputError("invalidXml");
        },
      }).parseFromString(text, "application/xml");
    } catch (error) {
      if (error instanceof XmlInputError) throw error;
      throw new XmlInputError("invalidXml");
    }
    xmlAssert(document.documentElement && !document.doctype, "invalidXml");
    const pending: { node: Node; depth: number }[] = [{ node: document, depth: 0 }];
    while (pending.length) {
      const { node, depth } = pending.pop()!;
      xmlAssert(++this.nodes <= this.limits.nodes && depth <= this.limits.depth, "xmlLimitExceeded");
      if (node.nodeType === 1)
        xmlAssert((node as Element).attributes.length <= this.limits.attributes, "xmlLimitExceeded");
      for (let child = node.lastChild; child; child = child.previousSibling)
        pending.push({ node: child, depth: depth + 1 });
    }
    this.cache.set(key, document);
    return document.cloneNode(true) as Document;
  }
}
