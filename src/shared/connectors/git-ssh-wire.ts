export const gitSshFrame = { ready: 0, stdout: 1, stderr: 2, exit: 3 } as const;
export const gitSshMaximumFrame = 1024 * 1024;
export const gitSshHeaderLimit = 8192;
export function encodeGitSshFrame(kind: number, contents: Buffer = Buffer.alloc(0)) {
  if (contents.length > gitSshMaximumFrame) throw new Error("Oversized Git transport frame");
  const header = Buffer.alloc(5);
  header[0] = kind;
  header.writeUInt32BE(contents.length, 1);
  return Buffer.concat([header, contents]);
}
