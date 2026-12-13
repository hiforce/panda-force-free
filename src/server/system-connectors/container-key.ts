import { checkoutAgent } from "./git-agent.js";
import { createHash } from "node:crypto";
import { utils } from "ssh2";
import type { CredentialEncryption, SecretEnvelope } from "../security/crypto/contracts.js";
import type { RecordStore } from "../storage-records/contracts.js";
import { ConnectorError } from "./errors.js";

export const containerKeyId = "git-container-key:installation";
const binding = {
  connectionId: "17fcd442-f473-43b3-aec2-4c8430cb600d",
  connectorId: "git-container-key",
  ownerId: "installation",
};

/** Installation-owned Git identity, independent of the host user's SSH login and of ephemeral replicas. */
export async function containerKey(
  store: RecordStore,
  cipher: CredentialEncryption,
  create: boolean,
  agentDirectory?: string,
) {
  let row = await store.read(containerKeyId);
  if (!row && agentDirectory) {
    const agent = await checkoutAgent(agentDirectory);
    if (agent) return agent;
  }
  if (!row && create) {
    const pair = utils.generateKeyPairSync("ed25519");
    const envelope = await cipher.seal(binding, { privateKey: pair.private });
    try {
      await store.transaction(async (tx) => {
        if (await tx.get(containerKeyId)) return;
        await tx.put(
          {
            id: containerKeyId,
            kind: binding.connectorId,
            owner: binding.ownerId,
            revision: 1,
            updatedAt: Date.now(),
            data: JSON.stringify(envelope),
          },
          null,
        );
      });
    } catch (error) {
      // A concurrent first insert may win on another replica.
      if (!(await store.read(containerKeyId))) throw error;
    }
    row = await store.read(containerKeyId);
    if (!row) throw new ConnectorError("unavailable");
  }
  if (!row) return null;
  if (row.kind !== binding.connectorId || row.owner !== binding.ownerId) throw new ConnectorError("unavailable");
  const { privateKey } = await cipher.open(binding, JSON.parse(row.data) as SecretEnvelope);
  if (typeof privateKey !== "string") throw new ConnectorError("unavailable");
  const key = utils.parseKey(privateKey);
  if (key instanceof Error || Array.isArray(key) || !key.isPrivateKey() || key.type !== "ssh-ed25519")
    throw new ConnectorError("unavailable");
  const bytes = key.getPublicSSH();
  const fingerprint = "SHA256:" + createHash("sha256").update(bytes).digest("base64").replace(/=+$/, "");
  return { privateKey, view: { publicKey: "ssh-ed25519 " + bytes.toString("base64"), fingerprint } };
}
