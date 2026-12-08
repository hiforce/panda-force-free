# System type plugins

The application discovers versioned `plugin.json` definitions recursively in this reviewed, image-owned directory at startup. A manifest selects a registered native adapter by ID; it is not a JavaScript import, executable command, installation script, or source of credentials.

- `harness/`: Harness runtime types and supported connection sources.
- `executors/`: executor definitions, reviewed API model catalogs, and the installed CLI adapter type. CLI packages still require the existing operator-approved versioned manifests and verification receipts.
- `storage/`: storage and publication target types.
- `connectors/`: connection types; user-owned instances and their encrypted credentials are stored separately.
- `remote/`: reserved for a subsequent migration; existing remote sessions are unchanged.

Type and revision identities remain stable across upgrades. Invalid, duplicate, oversized, or unsupported definitions fail validation. User workspaces and browser uploads are never scanned for system plugins. Adding executable adapter functionality requires reviewed application code and adapter registration, not a manifest-selected shell command. The separate user-installed content plugin mechanism and its approval lifecycle remain intact.
