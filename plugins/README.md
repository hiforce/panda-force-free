# System type plugins

The application discovers versioned `plugin.json` definitions recursively in this reviewed, image-owned directory at startup. A manifest selects a registered native adapter by ID; it is not a JavaScript import, executable command, installation script, or source of credentials.

- `harness/`: Harness runtime types and supported connection sources.
- `executors/`: executor definitions, reviewed API model catalogs, and the installed CLI adapter type. CLI packages still require the existing operator-approved versioned manifests and verification receipts.
- `storage/`: storage and publication target types.
- `connectors/`: connection types; user-owned instances and their encrypted credentials are stored separately.
- `remote/`: reserved for a subsequent migration; existing remote sessions are unchanged.

Type and revision identities remain stable across upgrades. Invalid, duplicate, oversized, or unsupported definitions fail validation. User workspaces and browser uploads are never scanned for system plugins. Adding executable adapter functionality requires reviewed application code and adapter registration, not a manifest-selected shell command. The separate user-installed content plugin mechanism and its approval lifecycle remain intact.

## Harness native profile providers

The generic Harness profile assembler binds the installed `harness` manifests to reviewed `HarnessProfileProvider` registrations. Each provider owns its native default/process/remote profiles, host socket factory, application capability restrictions and optional model-connector profile. The assembly layer handles only discovery, ordering, identity validation and the common profile contract.

To add an adapter, implement a reviewed provider module under `src/server/harness/`, add its registration to the composition root `profile-providers.ts`, and add the matching versioned manifest under `plugins/harness/`. The supported kind/protocol contract must also recognize the reviewed type. No provider-specific changes belong in `profiles.ts`. Missing, duplicate, unknown or mismatched adapter registrations fail closed. Manifests remain declarative and cannot load arbitrary executable code.
