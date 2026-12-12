import type {
  ConnectionInput,
  ConnectionTest,
  PublicationConnection,
  PublicationRoot,
} from "../../shared/connections/contracts.js";

/** Connector policies validate targets and capabilities, never execute publication jobs. */
export interface ConnectionConnector {
  id: string;
  /** True when target inspection and testing are local operations that must run inside a metadata transaction. */
  readonly transactionalInspection?: boolean;
  /** True when the published destination resides in a local host directory subject to workspace destination policy. */
  readonly localDestination?: boolean;
  /** True when the target supports remote two-phase staging recovery. */
  readonly remoteRecovery?: boolean;
  parse(input: unknown): ConnectionInput;
  target(input: ConnectionInput): string;
  roots(): PublicationRoot[];
  inspect(owner: string, input: ConnectionInput): Promise<void>;
  test(owner: string, connection: PublicationConnection): Promise<ConnectionTest>;
  credential(input: unknown): Record<string, unknown>;
  ready(connection: PublicationConnection): void;
}
export interface ConnectionSecrets {
  read(owner: string, connection: PublicationConnection): Promise<Record<string, unknown>>;
}
