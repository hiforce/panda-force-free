---
title: Panda CLI
description: Install Panda CLI, authorize a profile, automate PandaForce workflows, and look up every public command.
---

# Panda CLI

Run PandaForce from a terminal or CI job. This guide covers **Panda CLI 1.7.0**, which uses HTTP protocol 1. The client connects to a PandaForce instance with your registered access key. The instance provides the commands, projects, engines and services available to that key. Check both the installed version and the server's capabilities before automating a workflow.

## Install

| Method | When to use it | Command |
| --- | --- | --- |
| npm tarball | Install on a workstation with Node.js 22 or later | `npm install --global ./hiforceai-panda-cli-1.7.0.tgz` |
| Offline ZIP | Run a standalone copy with Node.js 22 or later | Extract `panda-cli-1.7.0.zip`, then run `node bin/panda.mjs --version` |
| Docker Compose | Use the CLI bundled with the running PandaForce image | `docker compose exec panda-force panda --version` |
| Matching source checkout | Build the tarball and ZIP locally | Install the repository dependencies with `bun install --frozen-lockfile`, then run `bun run package:cli` from the repository root |

[Download the Panda CLI 1.7.0 npm package](https://raw.githubusercontent.com/hiforce/panda-force-free/panda-cli-v1.7.0/panda-docs/static/downloads/cli/hiforceai-panda-cli-1.7.0.tgz) · [SHA-256 checksum](https://raw.githubusercontent.com/hiforce/panda-force-free/panda-cli-v1.7.0/panda-docs/static/downloads/cli/hiforceai-panda-cli-1.7.0.tgz.sha256).

You can also use the offline ZIP or build both packages from the matching source checkout. Local builds write the packages to `dist/`. For the ZIP, verify `panda-cli-1.7.0.zip.sha256` before extracting and run `sha256sum -c SHA256SUMS` from the extracted directory. On Windows, run `node .\bin\panda.mjs` with the same arguments. The packaged client needs no project files or separate npm runtime dependencies.

```bash
panda --version
panda guide --json > panda-cli-commands.json
```

## Authorize and connect

1. Sign in to the PandaForce instance and open **Settings → Access**. Register a client of type **CLI** and set its expiry.
2. Choose specific projects or all projects currently accessible to your account. Grant only the capabilities needed for the workflow. With the all-accessible setting, future project grants can also become available to the key. Project membership and the CLI key's capabilities are both checked.
3. Save the one-time API key in a private file. Use standard input to configure a profile. Replace the URL below with the origin of your instance. HTTPS is required for remote instances. Loopback addresses may use HTTP.

```bash
panda auth setup --base-url https://panda.example.com \
  --profile work --api-key-stdin < "$HOME/.secrets/panda.key"
panda doctor --profile work --json
panda projects list --profile work --json
panda system capabilities --project PROJECT --profile work --json
```

Replace `PROJECT` with a returned project ID. Use `personal` only on commands that support the personal workspace and with a key that grants it. Diagnostics such as database status require the relevant capability and administrator access. A missing runtime or service can make a command unavailable even when the key is valid.

An existing registration export can be configured with `panda register --file registration.json --profile work` followed by `panda auth login --api-key-stdin --profile work < "$HOME/.secrets/panda.key"`. Use `panda auth profiles --json` to list saved profiles, `panda auth use work` to choose an interactive default, and `panda auth status --profile work --json` to check access. Use a different profile when changing server or client ID.

## Configure CI

Use an explicit `--profile` for scripts. Store the profile outside the repository under the default `~/.panda-force/cli/` directory or a private directory selected with `PANDA_CLI_HOME`. The runner can use a saved registration plus `PANDA_API_KEY` injected by the CI secret store. A Bot service task can instead use `PANDA_ASSISTANT_API_KEY` with `--base-url` and `--assistant`. Keep each key out of command arguments, URLs, logs and project files.

For remote commands, `--json` emits one result on stdout, typically under `data` with the service's `requestId`. Errors go to stderr. Keep service receipts and allocate an operation ID for each intended write. Retry the same operation with the same ID and identical input wherever the command supports idempotency. `--timeout` accepts 1–60 seconds and controls the CLI request. Accepted jobs continue on the server after the CLI stops waiting.

Use `--input FILE` for commands requiring a structured object. The file contains the complete arguments object, including any `project`, IDs or version fields, plus the command's `payload` if required. Do not also supply those arguments as individual flags. Global options such as `--profile` and `--json` still go on the command line. Commands for uploads, Bot tasks and bundle review use the input files described in their own examples.

## Manage an instance, skills and templates

```bash
panda system status --profile work --json
panda system runtimes list --profile work --json
panda system runtimes check --runtime RUNTIME --profile work --json
panda system storage status --profile work --json
panda system database status --profile work --json
panda skills list --project PROJECT --profile work --json
panda skills review --file skill.json --profile work --json
panda templates review --file template.json --profile work --json
```

Runtime listing uses cached metadata. The check probes an authorized runtime connection. Runtime enable/disable and package changes require the current revision. For an install or update, keep the reviewed filename and bytes and put the reviewed selection in the `approval` object of the input file. For skills this includes `id`, `expectedRevision`, `reviewHash`, `selected` and `capabilities`. For templates use the returned approval data and selected items from the review.

```bash
panda skills install --file skill.json --input skill-approval.json --profile work --json
panda templates install --file template.json --input template-approval.json --profile work --json
panda skills export --id PACKAGE --source-version VERSION --sha256 DIGEST \
  --out ./skill-export.json --profile work --json
```

When a review becomes stale, review the current package and capabilities before trying again. Use the exact ID, version and digest for an export.

## Manage assistants and submit Bot tasks

The management profile needs the assistant management or key issuance capabilities. A Bot task profile uses a separate key scoped to the Bot. Give `--out` a new path in a private directory. Key issuance writes the one-time secret there with private permissions.

```bash
panda assistants list --profile work --json
panda assistants keys issue --id ASSISTANT --name automation --days 30 \
  --out "$HOME/.secrets/bot.key" --profile work --json
panda assistants auth setup --base-url https://panda.example.com --assistant BOT_CODE \
  --profile bot --api-key-stdin < "$HOME/.secrets/bot.key"
panda assistants tasks submit --input task.json --request-id ITEM-001-v1 --profile bot --json
panda assistants tasks wait --id TASK --seconds 20 --profile bot --json
panda assistants tasks result --id TASK --profile bot --json
```

Save the following input as `task.json`.

```json
{
  "externalTaskId": "ITEM-001",
  "instructions": "Summarize the supplied material",
  "input": { "text": "Example material", "images": [] }
}
```

Save the returned task ID for status, results and cancellation. After an uncertain submission, reuse the original input and request ID. Check task status and the external receipt before acting again on an in-flight callback. When issuance is interrupted, list keys with `assistants keys list` and revoke the orphaned key before issuing another. See the [Bot API quickstart](./bot-api-quickstart.md) for external integration.

## Work with projects, documents and files

```bash
panda projects read --project PROJECT --profile work --json
panda projects members list --project PROJECT --profile work --json
panda spaces list --project PROJECT --profile work --json
panda documents list --project PROJECT --profile work --json
panda documents create --input create-document.json --profile work --json
```

Save the following input as `create-document.json`.

```json
{
  "project": "PROJECT",
  "requestId": "OPERATION_UUID",
  "payload": { "title": "Example", "locale": "en", "treeVersion": 0 }
}
```

Use the tree version from `documents list` for an existing project. For `documents update`, pass the draft's `version` and `baseRevisionId` in `payload` along with `working`. For a rich-text document include its complete `working.body`. The following example shows a single paragraph.

```json
{
  "schema": 1,
  "format": "richtext",
  "document": {
    "type": "doc",
    "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "Example body" }] }]
  }
}
```

For `documents save`, carry the updated draft version and original document revision ID into `payload.draftVersion` and `payload.revisionId`. Keep one UUID per intended create, update or save. If a version conflicts, reread the document, reconcile the edits and prepare a fresh operation. Project edits and session assignments use the project catalog revision. Project membership edits use the separate revision returned by `projects members list`.

```bash
panda documents read --project PROJECT --id DOCUMENT --profile work --json
panda documents export --project PROJECT --id DOCUMENT \
  --source-version REVISION_UUID --format markdown --profile work --json
panda sources ingest --project PROJECT --file ./report.html --input metadata.json --profile work --json
panda workspace files read --project PROJECT --path README.md --format metadata --profile work --json
panda workspace files download --project PROJECT --path README.md --sha256 DIGEST \
  --out ./README.saved.md --profile work --json
```

For a local HTML upload, provide metadata with `id` (`c-` followed by a UUID), `operationId` (a UUID), `kind` (`web`), `title` and `locale`. Importing a saved asset uses its exact asset ID and version. Registered source connections require the connection version, relative path and SHA-256. Download commands use a new local destination and verify the received size and digest.

## Search, retrieve knowledge and inspect memory

```bash
panda search status --project PROJECT --profile work --json
panda search query --project PROJECT --query "storage retries" --mode text --profile work --json
panda knowledge records read --project PROJECT --id RECORD --profile work --json
panda knowledge rules list --project PROJECT --profile work --json
panda memory graph --project PROJECT --profile work --json
panda memory preferences read --project PROJECT --profile work --json
```

Semantic and hybrid search require a configured vector source and the explicit `knowledge:records:read` capability in addition to `search:read`. Approved knowledge records and private knowledge tasks have different IDs. Use `knowledge list`, `knowledge read` and `knowledge status` for private tasks. When an update reports `previous.reviewRequired`, page through the saved comparison with `knowledge previous` and use the exact returned `previous.state` and current review revision when approving. Memory changes require the current revision and permission for the selected project or session.

For paginated commands, use the returned `nextCursor` or `nextOffset` with the same filters. For `sources list`, include the returned `head` with subsequent offsets. Restart the listing if that source head changes.

## Start a creation and retrieve its artifact

```bash
panda creations options --project PROJECT --profile work --json
panda creations start --input creation.json --profile work --json
panda jobs wait --project PROJECT --kind creation --id JOB --seconds 20 --profile work --json
panda jobs artifacts --project PROJECT --kind creation --id JOB --profile work --json
panda artifacts download --project PROJECT --id ASSET --version VERSION \
  --out ./result.pdf --profile work --json
```

Use the creation options and current document tree to choose the runtime profile, output type, locale and parent. The start payload carries the prompt, profile ID, tree version and selections. If the job requests input, read the creation for its question ID and answer through `creations answer`. Check the returned state and `waitTimedOut` before waiting again. A timed-out wait may return an active job. The generic job commands also support `--kind knowledge`; grant read access to the underlying workflow.

## Continue a session and switch Harness

```bash
panda sessions list --project PROJECT --profile work --json
panda sessions create --project PROJECT --runtime RUNTIME --request-id OPERATION_UUID --profile work --json
panda sessions send --input turn.json --profile work --json
panda sessions watch --project PROJECT --id SESSION --seconds 20 --profile work --json
panda sessions steer --input supplement.json --profile work --json
panda sessions switch --project PROJECT --id SESSION --runtime TARGET --revision REVISION --profile work --json
```

For `turn.json`, supply `project`, `id` (the session reference), `requestId` and `payload` with its `text`. A supplement also needs `turn` (the active turn ID from the receipt) and a new request ID for the supplement. Send only when the current runtime reports `canSteer`. Continue reading with the returned `after` value and merge messages by ID. For a switch, wait for the active turn to finish and use the current conversation revision. Switch and steering support depend on the selected runtime, its workspace and its advertised capabilities.

## Build and publish

```bash
panda builds start --input build.json --profile work --json
panda builds read --project PROJECT --id BUILD --profile work --json
panda builds logs --project PROJECT --id BUILD --profile work --json
panda publish targets list --project PROJECT --profile work --json
panda publish website prepare --input website-plan.json --profile work --json
panda publish website commit --project PROJECT --id PLAN --fingerprint REVIEWED_HASH --profile work --json
panda publish website status --project PROJECT --id PLAN --profile work --json
```

Build from a specific document space and `spaceVersion`. Review the publication plan and destination before submitting its exact fingerprint. X threads use X Post. X Article has separate draft and publication plans and submissions. X submission payloads explicitly record platform cost and eligibility confirmation. If a publication result is uncertain, check its status and use the applicable reconcile command. For X recovery use `inspect` to find evidence, then `adopt` only after reviewing the returned evidence and confirming the existing result.

## Connect Codex or Claude Code

```bash
panda integrations install --target codex --directory "$HOME/.agents/skills" --profile work
panda integrations install --target claude --directory "$HOME/.claude/skills" --profile work
panda integrations inspect --target codex --directory "$HOME/.agents/skills" --profile work
panda mcp serve --profile work
```

Specify the client skill directory explicitly. Installed skill files contain instructions and command schemas. They do not contain a registration or key. Configure the MCP client to launch the last command over stdio. Its stdout is reserved for MCP frames. The CLI profile supplies credentials privately. For an upgrade, inspect the installed files, uninstall the owned copy and reinstall. Edited files are preserved for review.

## Recover from failures

| Exit code | Meaning | What to do |
| --- | --- | --- |
| 0 | The command completed successfully | Check the returned state when the result is an asynchronous job. |
| 1 | Instance, dependency or transport unavailable | Run `panda doctor`. For a write with an uncertain response, locate the existing operation before retrying. |
| 2 | Invalid input, unknown command or unavailable ID | Use `panda guide --json` and check the client version, resource ID and argument types. |
| 3 | Authentication required | Check the profile, key expiry and revocation. |
| 4 | Forbidden | Check the project's current membership, client capabilities and any administrator requirement. |
| 5 | Resource version, review or index changed | Read the current version, receipt or result set before retrying. |
| 6 | Size, rate or concurrency limit | Respect the command's limits and back off. |
| 7 | Configuration incomplete or feature unready | Check the relevant service or index status. |

`panda auth logout` removes the locally saved credential. Revoke a compromised key in PandaForce to stop further use, then configure a replacement profile. A registration or project grant can be revoked even if it was valid when the script first ran.

## Command reference

Generated from the Panda CLI 1.7.0 public registry. The 157 commands below show the basic invocation and client capability. Run `panda guide --json` for argument types and JSON Schema.

Assistant task calls require the Bot's task key. A dash means there is no separate CLI capability entry. The command's authentication or local file requirements still apply.

### Client and system

| Command | CLI capability | Purpose |
| --- | --- | --- |
| `panda system status` | — | Read this PandaForce instance's version, readiness and available CLI services. |
| `panda system capabilities` | — | Inspect registered command availability for this key, optionally within a project. Optional flags `--project`. |
| `panda system runtimes list` | `runtimes:read` | List visible runtimes and their cached capabilities without contacting model providers. |
| `panda system runtimes check --runtime VALUE` | `runtimes:check` | Probe an authorized runtime connection and discover its protocol capabilities. |
| `panda system storage status` | `system:read` | Inspect original storage configuration without paths or credentials. |
| `panda system database status` | `system:read` | Read database backend readiness and migration phase. |
| `panda system users list` | `system:read` | List installation users, roles and access status. |
| `panda system clients list` | `clients:read` | List owned registered client metadata and expiry. Optional flags `--offset`. |
| `panda system clients revoke --client VALUE --request-id VALUE` | `clients:write` | Revoke another registered client owned by this account. |
| `panda system runtimes enable --runtime VALUE --revision VALUE` | `runtimes:write` | Enable an existing runtime at the expected revision. |
| `panda system runtimes disable --runtime VALUE --revision VALUE` | `runtimes:write` | Disable new work on an existing non-default runtime. |
| `panda system users invite --input FILE` | `users:write` | Queue a member invitation using configured account mail. JSON fields `requestId`, `payload`. |
| `panda media list` | `media:read` | List executor presets, connections and named credentials. |
| `panda media connect --id VALUE --revision VALUE --preset VALUE` | `media:connect` | Test and save an executor using a named credential or a key from standard input. Optional flags `--model`, `--name`, `--base-url`, `--api-key-stdin`, `--credential-id`. |
| `panda media credentials save --id VALUE --revision VALUE --target VALUE --name VALUE` | `media:connect` | Create or update a named executor credential. Pass a new provider key through standard input. Optional flags `--base-url`, `--api-key-stdin`. |
| `panda media credentials remove --id VALUE --revision VALUE` | `media:connect` | Remove a named executor credential and revoke access through its references. |
| `panda media remove --id VALUE --revision VALUE` | `media:connect` | Remove an owned executor connection at its expected revision. |
| `panda media cli list` | `media:admin` | List the CLI packages prepared by the media worker. |
| `panda media cli instructions --id VALUE --revision VALUE` | `media:admin` | Read the reviewed installation and usage instructions for a CLI package. |
| `panda media cli register --id VALUE --revision VALUE --fingerprint VALUE` | `media:admin` | Verify and register the exact reviewed package on the media worker. |
| `panda register --file FILE` | — | Register a saved Panda client. |
| `panda auth setup --base-url URL --api-key-stdin` | — | Verify a Panda server and save the scoped client profile. |
| `panda auth login --api-key-stdin` | — | Read the API key from standard input. |
| `panda auth status` | — | Check current client access. |
| `panda auth profiles [--offset NUMBER]` | — | List saved CLI profiles. |
| `panda auth use PROFILE` | — | Select a saved CLI profile. |
| `panda auth logout` | — | Remove the saved local credential. |
| `panda doctor` | — | Check connectivity and access. |
| `panda mcp serve` | — | Serve the registered tools over MCP stdio. |
| `panda integrations install --target codex\|claude --directory DIR` | — | Manage the Panda skill files. |
| `panda integrations inspect --target codex\|claude --directory DIR` | — | Manage the Panda skill files. |
| `panda integrations uninstall --target codex\|claude --directory DIR` | — | Manage the Panda skill files. |
| `panda help` | — | List commands. |
| `panda guide [--format html]` | — | Print command schemas or the canonical HTML manual. |
| `panda version` | — | Show the CLI and protocol versions. |

### Skills and templates

| Command | CLI capability | Purpose |
| --- | --- | --- |
| `panda skills list --project VALUE` | `skills:read` | List usable skills in an authorized project or personal space. Optional flags `--query`, `--cursor`. |
| `panda skills read --project VALUE --id VALUE` | `skills:read` | Read one catalog skill and its installed instructions by exact catalog ID. Optional flags `--source-version`. |
| `panda skills activate --id VALUE --source-version VALUE --request-id VALUE --revision VALUE` | `skills:write` | Activate a reviewed installed skill bundle version. |
| `panda skills deactivate --id VALUE --source-version VALUE --request-id VALUE --revision VALUE` | `skills:write` | Disable exports for the current installed skill version. |
| `panda skills remove --id VALUE --source-version VALUE --request-id VALUE --revision VALUE` | `skills:write` | Remove a reviewed installed skill bundle version. |
| `panda templates list --project VALUE` | `templates:read` | List available templates in an authorized scope. Optional flags `--query`, `--type`, `--cursor`. |
| `panda templates read --project VALUE --id VALUE` | `templates:read` | Read one available template by exact catalog ID. Optional flags `--source-version`. |
| `panda skills export --id PACKAGE --source-version VERSION --sha256 DIGEST --out FILE` | `skills:read` | Export an exact installed skill bundle. |
| `panda templates export --id TEMPLATE --source-version VERSION --sha256 DIGEST --out FILE` | `templates:read` | Export an exact portable template. |
| `panda skills review --file PACKAGE [--input SELECTION]` | `skills:review` | Review the digest and selected exports of a skill bundle. |
| `panda skills install --file PACKAGE --input APPROVAL` | `skills:write` | Install a reviewed skill bundle. |
| `panda skills update --file PACKAGE --input APPROVAL` | `skills:write` | Install a reviewed new immutable bundle version. |
| `panda templates review --file PACKAGE [--input SELECTION]` | `templates:review` | Review a portable template package. |
| `panda templates install --file PACKAGE --input APPROVAL` | `templates:write` | Install a reviewed portable template package. |

### Assistants and Bot tasks

| Command | CLI capability | Purpose |
| --- | --- | --- |
| `panda assistants list` | `assistants:read` | List assistant configurations owned by this account. Optional flags `--offset`. |
| `panda assistants read --id VALUE` | `assistants:read` | Read an owned assistant's configuration and permitted callback hosts. |
| `panda assistants keys list --id VALUE` | `assistants:keys:read` | Read owned key metadata for one assistant. |
| `panda assistants create --input FILE` | `assistants:write` | Create an assistant with a unique stable code. JSON fields `payload`. |
| `panda assistants update --input FILE` | `assistants:write` | Update an assistant's reviewed configuration revision. JSON fields `id`, `revision`, `payload`. |
| `panda assistants enable --id VALUE --revision VALUE` | `assistants:write` | Allow an installed assistant to accept new tasks. |
| `panda assistants disable --id VALUE --revision VALUE` | `assistants:write` | Keep existing assistant tasks and reject new submissions. |
| `panda assistants keys issue --id VALUE --name VALUE --days VALUE --out FILE` | `assistants:keys:write` | Issue a new scoped task key for one assistant. |
| `panda assistants keys revoke --id VALUE --key VALUE` | `assistants:keys:write` | Revoke a task key scoped to exactly one assistant. |
| `panda assistants auth setup --base-url URL --assistant CODE --api-key-stdin` | — | Save a private Bot task profile. |
| `panda assistants tasks submit --input FILE --request-id ID` | — | Submit an assistant task with a stable request ID. |
| `panda assistants tasks status --id TASK` | — | Read assistant task execution and callback status. |
| `panda assistants tasks result --id TASK` | — | Read the assistant's task decision and result. |
| `panda assistants tasks wait --id TASK [--seconds NUMBER]` | — | Wait for an assistant task to settle or need input. |
| `panda assistants tasks cancel --id TASK` | — | Cancel an assistant task by ID. |

### Projects and workspace files

| Command | CLI capability | Purpose |
| --- | --- | --- |
| `panda projects list` | — | List projects accessible to this key and the authenticated account. Optional flags `--offset`. |
| `panda projects read --project VALUE` | — | Read an authorized project's metadata and your role. |
| `panda projects members list --project VALUE` | `projects:members:read` | List the project's currently authorized members and revision. |
| `panda projects create --input FILE` | `projects:write` | Create a project and provision its existing workspace. JSON fields `requestId`, `revision`, `payload`. |
| `panda projects update --input FILE` | `projects:write` | Update a project's metadata against the catalog revision. JSON fields `project`, `revision`, `payload`. |
| `panda projects members grant --project VALUE --member VALUE --role VALUE --revision VALUE` | `projects:write` | Grant a member the specified project role. |
| `panda projects members revoke --project VALUE --member VALUE --revision VALUE` | `projects:write` | Block the selected member's access to this project. |
| `panda projects sessions attach --project VALUE --id VALUE --revision VALUE` | `projects:write` | Associate an authorized session and capture its current memory boundary. |
| `panda projects sessions detach --project VALUE --id VALUE --revision VALUE` | `projects:write` | Detach a session without deleting its history. |
| `panda workspace files list --project VALUE` | `workspace:read` | List visible-relative paths under the authorized project workspace. Optional flags `--path`. |
| `panda workspace files read --project VALUE --path VALUE` | `workspace:read` | Read a bounded UTF-8 file and its integrity digest. Optional flags `--sha256`, `--format`. |
| `panda workspace files download --project PROJECT --path FILE --sha256 DIGEST --out FILE` | `workspace:read` | Download a verified project workspace file. |

### Documents, sources and assets

| Command | CLI capability | Purpose |
| --- | --- | --- |
| `panda sources ingest --input FILE` | `assets:write` | Import a saved original or a verified file from an existing source connection. JSON fields `project`, `id`, `requestId`, `payload`. |
| `panda sources connections list --project VALUE` | `content:read` | List configured external document sources in a project. |
| `panda sources connections read --project VALUE --id VALUE` | `content:read` | Read an external document source without its host path or credentials. |
| `panda documents create --input FILE` | `documents:write` | Create a document in a project's document library with a stable request ID. JSON fields `project`, `requestId`, `payload`, `space` (optional). |
| `panda documents update --input FILE` | `documents:write` | Update the working draft using its checked version. JSON fields `project`, `id`, `requestId`, `payload`. |
| `panda documents save --input FILE` | `documents:write` | Save an exact working draft as an immutable revision. JSON fields `project`, `id`, `requestId`, `payload`. |
| `panda documents export --project VALUE --id VALUE --source-version VALUE --format VALUE` | `content:read` | Export a saved revision as Markdown or rich document JSON. |
| `panda assets list --project VALUE` | `content:read` | List saved assets and their versions in an authorized scope. Optional flags `--cursor`, `--type`. |
| `panda assets read --project VALUE --id VALUE` | `content:read` | Read saved asset metadata by ID without opening the original. Optional flags `--source-version`. |
| `panda sources list --project VALUE` | `content:read` | List saved document, web or slide originals with explicit kinds and a pagination head. Optional flags `--content-kinds`, `--search`, `--offset`, `--head`. |
| `panda sources read --project VALUE --id VALUE` | `content:read` | Read verified saved-original text and sections, optionally pinned to an exact version. Optional flags `--content-kinds`, `--source-version`. |
| `panda spaces list --project VALUE` | `content:read` | List document spaces available in an authorized project. |
| `panda documents list --project VALUE` | `content:read` | List saved documents in one authorized space. Optional flags `--space`, `--search`, `--offset`. |
| `panda documents read --project VALUE --id VALUE` | `content:read` | Read a saved document and its exact version. |
| `panda assets upload --project PROJECT --file FILE --input METADATA` | `assets:write` | Save a versioned original asset. |

### Search, knowledge and memory

| Command | CLI capability | Purpose |
| --- | --- | --- |
| `panda knowledge rules list --project VALUE` | `knowledge:read` | List the currently selected knowledge policy for this project. |
| `panda knowledge rules read --project VALUE --id VALUE` | `knowledge:read` | Read the configured knowledge policy and its revision. |
| `panda knowledge rules create --input FILE` | `knowledge:rules:write` | Create the first policy revision in the current project scope. JSON fields `project`, `payload`. |
| `panda knowledge rules update --input FILE` | `knowledge:rules:write` | Update an existing knowledge policy and preserve task history. JSON fields `project`, `id`, `revision`, `payload`. |
| `panda memory read --project VALUE --id VALUE` | `memory:read` | Read one authorized project memory and its saved evidence references. |
| `panda memory graph --project VALUE` | `memory:read` | Read the saved evidence graph without scheduling memory work. Optional flags `--topic`, `--plate`, `--focus`. |
| `panda memory preferences read --project VALUE` | `memory:read` | Read project or session writing and recall policy, or the personal memory language. Optional flags `--id`. |
| `panda memory preferences update --input FILE` | `memory:preferences:write` | Change memory preferences through the existing revision-checked project policy. JSON fields `project`, `revision`, `payload`, `id` (optional). |
| `panda memory search --project VALUE` | `memory:read` | Read authorized project memory entries with an optional text query. Optional flags `--query`, `--offset`. |
| `panda memory status --project VALUE --id VALUE` | `memory:read` | Read the memory organization status for an owned project conversation. |
| `panda memory organize --project VALUE --id VALUE --days VALUE --request-id VALUE` | `memory:organize` | Queue an explicit seven- or thirty-day organization task for an owned project conversation. |
| `panda search status --project VALUE` | `search:read` | Read index readiness without running a search, creating an index or calling an embedding service. |
| `panda search query --project VALUE --query VALUE` | `search:read` / `knowledge:records:read` | Search saved documents by text, or approved knowledge with explicit semantic or hybrid mode. Optional flags `--mode`, `--cursor`. |
| `panda knowledge records read --project VALUE --id VALUE` | `knowledge:records:read` | Read approved project knowledge and its source evidence, without exposing private task state. |
| `panda knowledge list --project VALUE` | `knowledge:read` | List a page of your knowledge tasks in one authorized space. Optional flags `--cursor`. |
| `panda knowledge status --project VALUE --id VALUE` | `knowledge:read` | Read task progress without loading its source bodies. |
| `panda knowledge read --project VALUE --id VALUE` | `knowledge:read` | Read your private knowledge task, draft, questions and outcome using its task ID. |
| `panda knowledge create --project VALUE --id VALUE --ids VALUE --purpose VALUE` | `knowledge:write` | Create a reviewable knowledge task using a stable operation ID. Optional flags `--content-kinds`. |
| `panda knowledge answer --input FILE` | `knowledge:write` | Answer pending knowledge questions. JSON fields `project`, `id`, `answers`. |
| `panda knowledge edit --input FILE` | `knowledge:write` | Edit a draft with its expected revision. JSON fields `project`, `id`, `revision`, `draft`. |
| `panda knowledge approve --project VALUE --id VALUE --revision VALUE` | `knowledge:approve` | Approve the exact draft revision and save it to files and Git. Optional flags `--previous-state`. |
| `panda knowledge previous --project VALUE --id VALUE` | `knowledge:read` | Read the saved knowledge snapshot captured by one of your private tasks. Optional flags `--offset`. |
| `panda knowledge cancel --project VALUE --id VALUE` | `knowledge:write` | Cancel a knowledge task. |
| `panda knowledge retry --project VALUE --id VALUE` | `knowledge:write` | Retry a failed knowledge task without duplicating its operation. |

### Creations and jobs

| Command | CLI capability | Purpose |
| --- | --- | --- |
| `panda creations options --project VALUE` | `creations:read` | Read the configured creation types, skills, and runtime choices. |
| `panda creations list --project VALUE` | `creations:read` | List recent creation tasks in one authorized scope. Optional flags `--state`, `--type`. |
| `panda creations read --project VALUE --id VALUE` | `creations:read` | Read a creation task, its outstanding questions, and saved results. |
| `panda creations start --input FILE` | `creations:run` | Start a creation task with reviewed inputs and a stable request ID. JSON fields `project`, `requestId`, `payload`. |
| `panda creations answer --input FILE` | `creations:run` | Answer a pending question on a creation task. JSON fields `project`, `id`, `questionId`, `payload`. |
| `panda creations follow-up --input FILE` | `creations:run` | Continue an existing creation as a new task with a stable request ID. JSON fields `project`, `id`, `requestId`, `payload`. |
| `panda creations cancel --project VALUE --id VALUE` | `creations:cancel` | Cancel a creation task and retain its history. |
| `panda creations retry --project VALUE --id VALUE --request-id VALUE` | `creations:run` | Retry a recoverable creation task using a stable request ID. |
| `panda jobs list --project VALUE --kind VALUE` | `jobs:read` | List creation or knowledge jobs with current project and domain access. Optional flags `--state`, `--cursor`. |
| `panda jobs status --project VALUE --kind VALUE --id VALUE` | `jobs:read` | Read the state and required action of a creation or knowledge job. |
| `panda jobs wait --project VALUE --kind VALUE --id VALUE` | `jobs:read` | Wait up to 25 seconds for a job to settle or require action. Optional flags `--seconds`. |
| `panda jobs artifacts --project VALUE --kind VALUE --id VALUE` | `jobs:read` | List the authorized saved result of one job. |
| `panda artifacts download --project PROJECT --id ASSET --version VERSION --out FILE` | `content:read` | Download and verify a saved asset. |

### Sessions

| Command | CLI capability | Purpose |
| --- | --- | --- |
| `panda sessions list --project VALUE` | `sessions:read` | List sessions in an authorized project or personal scope. Optional flags `--cursor`. |
| `panda sessions read --project VALUE --id VALUE` | `sessions:read` | Read visible session state by ID. |
| `panda sessions messages --project VALUE --id VALUE` | `sessions:read` | Read a page of visible session messages. Optional flags `--cursor`. |
| `panda sessions create --project VALUE --runtime VALUE --request-id VALUE` | `sessions:write` | Create an owned session using the selected Harness runtime. Optional flags `--input FILE` (`payload`). |
| `panda sessions send --input FILE` | `sessions:write` | Submit a turn to the existing conversation through its Harness. JSON fields `project`, `id`, `requestId`, `payload`. |
| `panda sessions watch --project VALUE --id VALUE` | `sessions:read` | Resume observing session output from the last revision. Optional flags `--after`, `--seconds`. |
| `panda sessions steer --input FILE` | `sessions:write` | Deliver a supplement to the expected active turn. JSON fields `project`, `id`, `turn`, `requestId`, `payload`. |
| `panda sessions cancel --project VALUE --id VALUE --turn VALUE` | `sessions:write` | Cancel this conversation's expected active turn. |
| `panda sessions switch --project VALUE --id VALUE --runtime VALUE --revision VALUE` | `sessions:write` | Switch the existing session to a configured runtime at the expected revision. |

### Builds and publishing

| Command | CLI capability | Purpose |
| --- | --- | --- |
| `panda builds list --project VALUE --space VALUE` | `builds:read` | List builds associated with a project document space. |
| `panda builds read --project VALUE --id VALUE` | `builds:read` | Read saved build progress and artifact availability. |
| `panda builds start --input FILE` | `builds:write` | Start a build of a pinned document space revision. JSON fields `project`, `space`, `requestId`, `payload`. |
| `panda builds logs --project VALUE --id VALUE` | `builds:read` | Read the bounded log of a site build. |
| `panda builds cancel --project VALUE --id VALUE` | `builds:write` | Cancel a project site build and preserve its receipt. |
| `panda publish website prepare --input FILE` | `publishing:prepare` | Prepare an exact website build and destination for review. JSON fields `project`, `requestId`, `payload`. |
| `panda publish website commit --project VALUE --id VALUE --fingerprint VALUE` | `publishing:write` | Commit a reviewed website plan by its fingerprint. |
| `panda publish website reconcile --project VALUE --id VALUE` | `publishing:write` | Reconcile the existing website publication with the recorded destination. |
| `panda publish x-post prepare --input FILE` | `publishing:prepare` | Prepare an authorized post or thread from a saved variant. JSON fields `project`, `requestId`, `payload`. |
| `panda publish x-post submit --input FILE` | `publishing:write` | Submit an exact reviewed X Post plan. JSON fields `project`, `id`, `fingerprint`, `payload`. |
| `panda publish x-article draft --input FILE` | `publishing:prepare` | Prepare an authorized X Article draft from a saved variant. JSON fields `project`, `requestId`, `payload`. |
| `panda publish x-article prepare --project VALUE --id VALUE --request-id VALUE` | `publishing:prepare` | Prepare publication for a successfully verified article draft. |
| `panda publish x-article submit-draft --input FILE` | `publishing:write` | Submit the reviewed plan to create an X Article draft. JSON fields `project`, `id`, `fingerprint`, `payload`. |
| `panda publish x-article submit --input FILE` | `publishing:write` | Submit a reviewed X Article for publication. JSON fields `project`, `id`, `fingerprint`, `payload`. |
| `panda publish x-post reconcile --input FILE` | `publishing:write` | Inspect an uncertain X Post result or adopt verified evidence. JSON fields `project`, `id`, `fingerprint`, `payload`. |
| `panda publish x-article reconcile --input FILE` | `publishing:write` | Recover an uncertain X Article draft or publish receipt. JSON fields `project`, `id`, `fingerprint`, `payload`, `stage` (optional). |
| `panda publish targets list --project VALUE` | `publishing:read` | List authorized website and X targets without exposing credentials. |
| `panda publish website status --project VALUE --id VALUE` | `publishing:read` | Read website publication status and its public release receipt. |
| `panda publish x-post status --project VALUE --id VALUE` | `publishing:read` | Read an X Post or thread publication status. |
| `panda publish x-article status --project VALUE --id VALUE` | `publishing:read` | Read X Article draft or publish status. Optional flags `--stage`. |
