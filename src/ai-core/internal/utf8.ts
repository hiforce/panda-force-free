const utf8Encoder = new TextEncoder();
export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}
