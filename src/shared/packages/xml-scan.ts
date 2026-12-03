import { xmlAssert } from "./xml-errors.js";

/** Bound allocation before DOM construction; the XML parser remains the syntax authority. */
export function scanXmlBudget(text: string, limits: { nodes: number; depth: number; attributes: number }) {
  let cursor = 0,
    nodes = 1,
    depth = 0;
  const count = () => xmlAssert(++nodes <= limits.nodes, "xmlLimitExceeded");
  while (cursor < text.length) {
    const start = text.indexOf("<", cursor);
    if (start !== cursor) count();
    if (start < 0) break;
    if (text.startsWith("<!--", start) || text.startsWith("<![CDATA[", start) || text.startsWith("<?", start)) {
      const comment = text.startsWith("<!--", start),
        cdata = text.startsWith("<![CDATA[", start),
        end = comment ? "-->" : cdata ? "]]>" : "?>",
        offset = comment ? 4 : cdata ? 9 : 2,
        stop = text.indexOf(end, start + offset);
      xmlAssert(stop >= 0, "invalidXml");
      count();
      cursor = stop + end.length;
      continue;
    }
    xmlAssert(!text.startsWith("<!", start), "invalidXml");
    if (text.startsWith("</", start)) {
      const stop = text.indexOf(">", start + 2);
      xmlAssert(stop >= 0 && depth > 0, "invalidXml");
      depth--;
      cursor = stop + 1;
      continue;
    }
    count();
    let index = start + 1,
      attributes = 0;
    while (index < text.length && !/[\s/>]/.test(text[index]!)) index++;
    xmlAssert(index > start + 1, "invalidXml");
    while (index < text.length) {
      while (/\s/.test(text[index] ?? "")) index++;
      if (text[index] === ">" || (text[index] === "/" && text[index + 1] === ">")) break;
      xmlAssert(++attributes <= limits.attributes, "xmlLimitExceeded");
      const name = index;
      while (index < text.length && !/[\s=/>]/.test(text[index]!)) index++;
      xmlAssert(index > name, "invalidXml");
      while (/\s/.test(text[index] ?? "")) index++;
      xmlAssert(text[index++] === "=", "invalidXml");
      while (/\s/.test(text[index] ?? "")) index++;
      const quote = text[index++];
      xmlAssert(quote === "'" || quote === '"', "invalidXml");
      const stop = text.indexOf(quote, index);
      xmlAssert(stop >= index && !text.slice(index, stop).includes("<"), "invalidXml");
      index = stop + 1;
    }
    xmlAssert(index < text.length, "invalidXml");
    if (text[index] === "/") cursor = index + 2;
    else {
      xmlAssert(++depth <= limits.depth, "xmlLimitExceeded");
      cursor = index + 1;
    }
  }
  xmlAssert(depth === 0, "invalidXml");
  return nodes;
}
