import { randomUUID } from "node:crypto";
import { SearchError } from "../../shared/search/contracts.js";
import { searchId, searchRecord, searchText } from "../../shared/search/validation.js";
import {
  StorageSession,
  type StorageMode,
  type StorageTransaction,
  type StorageValue,
} from "../../shared/storage/session.js";
import type { CredentialCipher } from "../security/crypto/cipher.js";
import type { KnowledgeConnection, SearchConnection } from "./connection.js";
import { SearchHttp } from "./providers/http.js";

type Descriptor = { descriptor: string };
type EncryptedCredential = { envelope: string; binding: string };
type ConnectionProfile = SearchConnection & { managed: boolean };
type SearchCredentials = { password?: string; apiKey?: string; ca?: string };

export interface SearchConnectionRows {
  connections(): StorageValue<Descriptor[]>;
  connection(id: string): StorageValue<Descriptor | null>;
  credential(id: string): StorageValue<EncryptedCredential | null>;
  knowledge(): StorageValue<Descriptor[]>;
  insertConnection(id: string, descriptor: string, envelope: string, binding: string): StorageValue<unknown>;
  insertKnowledge(id: string, descriptor: string): StorageValue<unknown>;
}

const publicFields = new Set(["id", "kind", "url", "model", "dimensions", "prefix", "username"]);

function publicManagedProfile(connection: SearchConnection): ConnectionProfile {
  const descriptor = Object.fromEntries(
    Object.entries(connection).filter(([field]) => publicFields.has(field)),
  ) as SearchConnection;
  return { ...descriptor, managed: true };
}

function newProfile(input: Record<string, unknown>, id: string) {
  const { kind } = input;
  if (!["elasticsearch", "milvus", "ollama", "openai"].includes(String(kind))) throw new SearchError("invalidInput");
  const url = new URL(searchText(input.url, 2000));
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new SearchError("invalidInput");
  const connection: SearchConnection = { id, kind: kind as SearchConnection["kind"], url: url.href.replace(/\/$/, "") };
  for (const field of ["username", "model", "prefix"] as const)
    if (input[field]) connection[field] = searchText(input[field], 200);
  if (connection.prefix && !/^[a-z][a-z0-9_]{0,24}$/.test(connection.prefix)) throw new SearchError("invalidInput");
  if (input.dimensions !== undefined) {
    if (!Number.isSafeInteger(input.dimensions) || Number(input.dimensions) < 1 || Number(input.dimensions) > 65536)
      throw new SearchError("invalidInput");
    connection.dimensions = Number(input.dimensions);
  }
  if (["ollama", "openai"].includes(connection.kind) && (!connection.model || !connection.dimensions))
    throw new SearchError("invalidInput");
  const credentials: Record<string, string> = {};
  for (const field of ["password", "apiKey", "ca"] as const) {
    const value = input[field];
    if (!value) continue;
    if (typeof value !== "string" || value.length > 16384) throw new SearchError("invalidInput");
    credentials[field] = value;
  }
  if (credentials.password && (!connection.username || credentials.apiKey)) throw new SearchError("invalidInput");
  return { connection, credentials };
}

/** Provisioning and lookup share one credential-origin decision across the native stores. */
export class SearchConnectionProfiles<M extends StorageMode> {
  private readonly reads: StorageSession<M>;
  private readonly writes: StorageSession<M>;

  constructor(
    mode: M,
    private readonly rows: SearchConnectionRows,
    private readonly cipher: Pick<CredentialCipher, "seal" | "open">,
    private readonly configured: {
      connections: readonly SearchConnection[];
      knowledge: readonly KnowledgeConnection[];
    },
    transactions: { reads: StorageTransaction<M>; writes: StorageTransaction<M> },
  ) {
    this.reads = new StorageSession(mode, transactions.reads, "search connection");
    this.writes = new StorageSession(mode, transactions.writes, "search connection");
  }

  private readKnowledge() {
    return this.reads.step(this.rows.knowledge(), (rows) => [
      ...this.configured.knowledge,
      ...rows.map((row) => JSON.parse(row.descriptor) as KnowledgeConnection),
    ]);
  }

  knowledge() {
    return this.reads.transaction(() => this.readKnowledge());
  }

  addKnowledge(input: unknown) {
    return this.writes.transaction(() => {
      const { id, vectors, embeddings } = searchRecord(input, ["id", "vectors", "embeddings"]);
      const profile = { id: searchId(id), vectors: searchId(vectors), embeddings: searchId(embeddings) };
      return this.writes.step(this.resolve(profile.vectors), ({ connection }) => {
        if (connection.kind !== "milvus") throw new SearchError("configuration", 409);
        return this.writes.step(this.resolve(profile.embeddings), ({ connection: model }) => {
          if (!["ollama", "openai"].includes(model.kind)) throw new SearchError("configuration", 409);
          return this.writes.step(this.readKnowledge(), (profiles) => {
            if (profiles.length >= 16) throw new SearchError("limit", 409);
            if (profiles.some((existing) => existing.id === profile.id)) throw new SearchError("conflict", 409);
            return this.writes.step(this.rows.insertKnowledge(profile.id, JSON.stringify(profile)), () => profile);
          });
        });
      });
    });
  }

  private publicConnections(): StorageValue<ConnectionProfile[]> {
    return this.reads.step(this.rows.connections(), (rows) => [
      ...this.configured.connections.map(({ id, kind, url, model, dimensions, prefix, username }) => ({
        id,
        kind,
        url,
        model,
        dimensions,
        prefix,
        username,
        managed: false,
      })),
      ...rows.map((row) => publicManagedProfile(JSON.parse(row.descriptor) as SearchConnection)),
    ]);
  }

  list() {
    return this.reads.transaction(() => this.publicConnections());
  }

  private resolve(id: string): StorageValue<{ connection: SearchConnection; origin: "configured" | "managed" }> {
    const configured = this.configured.connections.find((connection) => connection.id === id);
    if (configured) return { connection: configured, origin: "configured" };
    return this.reads.step(this.rows.connection(searchId(id)), (row) => {
      if (!row) throw new SearchError("configuration", 409);
      return { connection: JSON.parse(row.descriptor) as SearchConnection, origin: "managed" };
    });
  }

  get(id: string) {
    return this.reads.transaction(() => this.reads.step(this.resolve(id), ({ connection }) => connection));
  }

  private async credential(id: string): Promise<SearchCredentials> {
    const row = await this.rows.credential(id);
    if (!row) return {};
    return (await this.cipher.open(JSON.parse(row.binding), JSON.parse(row.envelope))) as SearchCredentials;
  }

  http(id: string) {
    return this.reads.transaction(() =>
      this.reads.step(
        this.resolve(id),
        ({ connection, origin }) =>
          new SearchHttp(connection, origin === "managed" ? () => this.credential(id) : undefined),
      ),
    );
  }

  async add(input: unknown): Promise<SearchConnection> {
    const values = searchRecord(input, [
      "id",
      "kind",
      "url",
      "username",
      "password",
      "apiKey",
      "ca",
      "model",
      "dimensions",
      "prefix",
    ]);
    const id = searchId(values.id);
    const profiles = await this.list();
    if (profiles.length >= 32) throw new SearchError("limit", 409);
    if (profiles.some((profile) => profile.id === id)) throw new SearchError("conflict", 409);
    const { connection, credentials } = newProfile(values, id);
    const binding = { connectionId: randomUUID(), connectorId: "search." + connection.kind, ownerId: "installation" };
    const envelope = await this.cipher.seal(binding, credentials);
    return await this.writes.transaction<SearchConnection>(() =>
      this.writes.step(this.publicConnections(), (current) => {
        if (current.some((profile) => profile.id === id) || current.length >= 32)
          throw new SearchError("conflict", 409);
        return this.writes.step(
          this.rows.insertConnection(id, JSON.stringify(connection), JSON.stringify(envelope), JSON.stringify(binding)),
          () => connection,
        );
      }),
    );
  }
}
