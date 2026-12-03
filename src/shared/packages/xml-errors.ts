export class XmlInputError extends Error {
  constructor(readonly code: "invalidXml" | "unsupportedXmlEncoding" | "xmlLimitExceeded") {
    super(code);
    this.name = "XmlInputError";
  }
}

export function xmlAssert(value: unknown, code: XmlInputError["code"]): asserts value {
  if (!value) throw new XmlInputError(code);
}
