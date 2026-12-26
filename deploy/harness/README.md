# Harness Runtime Deployment & Authentication Guide

This guide covers operator deployment details for PandaForce `0.2.32` Harness Runtimes: Grok managed account renewal, named profiles, container overlays, Linux host bridges, and custom base layers.

For end-user runtime selection and quick-start steps, see [panda-docs/docs/harness-runtimes.md](../../panda-docs/docs/harness-runtimes.md).

## Grok Build managed authentication

Combine the standard Compose file with the Grok overlay (`0.2.32` application and helper services default to `hiforceai/panda-force:0.2.32`):

```sh
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml up -d
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml \
  run --rm grok-auth grok --no-auto-update login --device-auth
```

- **Named volumes by default:** Account state lives in a private Docker named volume (compatible with both Linux and Docker Desktop). `grok-auth-socket-init` assigns ownership to `PUID`/`PGID` with `0700` permissions.
- **Optional Linux host directory:** Set `PANDA_FORCE_GROK_ACCOUNT_HOME_HOST=/absolute/operator-owned/grok-account` only when the directory and credential file are already owned by `PUID`/`PGID` with private permissions (the initializer never changes host-bind ownership). Never copy one rotating refresh token across independently managed homes.
- **Custom image / registry:** Set `PANDA_FORCE_IMAGE` explicitly so `panda-force` and both helper services use the exact same image. When building locally, include `docker-compose.build.yml` and build `panda-force` first.

### How native credential renewal works

- `grok-auth` owns the account directory; `panda-force` mounts only the private broker socket volume.
- Before model discovery, connection tests and chat dispatch, `grok-auth` rereads the native account file. Within five minutes of expiry, it invokes the native CLI's `models` command in an empty temp directory (`--no-auto-update`, stdin closed) under an account-side file lock—exercising native OAuth renewal without sending a prompt.
- Each isolated agent receives an atomic access-only snapshot (refresh tokens never enter prompts, catalogs or conversations). Failed refreshes back off briefly; rejected refresh grants require a new login, and already-dispatched prompts are never replayed automatically.
- Managed renewal requires a single account entry per native file. Use separate homes/services for distinct accounts.

### Host systemd broker (optional)

To run the broker directly on a Linux host instead of in Compose:

1. Bundle `src/server/harness/auth/main.ts` with `bun build --target=bun --outfile=/opt/panda-force/grok-auth/broker.js`.
2. Configure `PANDA_FORCE_GROK_AUTH_HOME`, `PANDA_FORCE_GROK_AUTH_COMMAND`, `PANDA_FORCE_GROK_AUTH_SOCKET` (`/run/panda-force-grok-auth-<user>/broker.sock`) and `PATH` in `/etc/panda-force/grok-auth-<user>.env`.
3. Install and enable `panda-force-grok-auth@.service` explicitly under the Unix user owning the Grok account, and bind-mount the private socket directory read-only into the container with a matching owner UID.

Preserve the runtime directory across restarts so existing container binds see recreated sockets, and never restore an old refresh token after native rotation.

## Named conversation runtimes

Expose operator profiles via the environment variables below, then register named instances in **Settings → Harness Runtimes → Add**. One profile can back multiple runtime names; use separate profiles when engines, credentials or connection endpoints differ.

| Environment variable | JSON array fields |
| --- | --- |
| `PANDA_FORCE_HARNESS_PROFILES` | Grok entries: `id`, `name`, absolute `command`, absolute `accountHome`, optional absolute `credentialSocket`. |
| `PANDA_FORCE_CODEX_HARNESS_PROFILES` | Additional Codex entries: `id`, `name`, absolute `socketPath` (must share identical project paths with PandaForce). |
| `PANDA_FORCE_ZCODE_HARNESS_PROFILES` | ZCode entries: `id`, `name`, absolute `command`, `builtinConfig`, `providerConfig`, `providerId`, `model`, plus optional `efforts` / `defaultEffort` and `creationImageHome`. |
| `PANDA_FORCE_ANTIGRAVITY_HARNESS_PROFILES` | Antigravity entries: `id`, `name`, dedicated absolute `accountHome`, optional `command` (default `/usr/local/bin/agy`), optional `deployment` (`local` \| `container`). |

### ZCode notes

- The tested combination is ZCode 4.2.1 / CLI `0.18.4` (`app-server --stdio`). Mount your private provider JSON read-only at runtime; `providerId` and `model` must match the file.
- For BigModel Coding Plan keys, configure ZCode's OpenAI-compatible endpoint `https://open.bigmodel.cn/api/coding/paas/v4`.
- For the official ZCode image plugin, set optional `creationImageHome` and follow [self-hosted creation setup](../../panda-docs/docs/self-hosted-creation.md#5-configure-native-zcode-image-generation).
- For end-user Compose setup, see [ZCode in Harness Runtimes](../../panda-docs/docs/harness-runtimes.md#zcode).

### Rebuild the Rocky base images with ZCode

The `0.2.32` public Rocky `linux/amd64` bases already include ZCode (`/usr/local/bin/zcode` and `/opt/panda-zcode/zcode-builtin.json`). To rebuild the ZCode layer from the pinned archive in `scripts/build/zcode-runtime.lock.json`:

```sh
archive_url=$(node -p 'require("./scripts/build/zcode-runtime.lock.json").archive.url')
mkdir -p .artifacts/zcode-base
curl --fail --location "$archive_url" --output .artifacts/zcode-base/ZCode.AppImage
node scripts/build/zcode-runtime.mjs prepare .artifacts/zcode-base/inputs .artifacts/zcode-base/ZCode.AppImage
docker build --network=none --platform linux/amd64 -f scripts/build/Dockerfile.zcode-bases \
  --target build-base -t panda-force-build-base:zcode-rocky .artifacts/zcode-base/inputs
docker build --network=none --platform linux/amd64 -f scripts/build/Dockerfile.zcode-bases \
  --target runtime-base -t panda-force-runtime-base:zcode-rocky .artifacts/zcode-base/inputs
```

Pass `--build-arg BUILD_BASE=...` and `--build-arg RUNTIME_BASE=...` when deriving from a private registry. Credentials, desktop binaries and session state remain outside derived images.

### Run two ZCode profiles alongside Codex and Grok

Make two private copies of `zcode-provider.example.json` and configure each with its own key. Keep the sample provider ID and model until you have verified the connection. To use a different model, edit the selected profile and that account's provider file together.

```sh
export PANDA_FORCE_ZCODE_PROVIDER_FILE="$HOME/.config/panda-force/zcode-primary.json"
export PANDA_FORCE_ZCODE_SECONDARY_PROVIDER_FILE="$HOME/.config/panda-force/zcode-secondary.json"
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml \
  -f deploy/harness/docker-compose.zcode.yml -f deploy/harness/docker-compose.zcode-multiple.example.yml \
  up -d --no-build
```

Add each profile in **Settings → Harness Runtimes** with a distinct name, access setting and any supported default model or reasoning level. The same engine can appear as multiple runtimes. Give each profile ID a stable value unique across all providers, including the built-in `codex` ID. Keep saved names and IDs when upgrading so existing sessions can resume.

To add operator-managed profiles, put the full JSON array for that provider in the application service's `environment` in the last Compose override. Compose replaces an environment value as a whole. Include existing entries when appending another one. Every executable, config file, directory and Unix socket in those arrays must use its absolute path **inside the application container**.

- **Codex** uses the built-in runtime with the installation's Codex account. For a separate account, run a separate account-owned app-server and mount its accessible Unix socket directory in the application. Add a `PANDA_FORCE_CODEX_HARNESS_PROFILES` entry such as `{"id":"codex-team","name":"Codex Team","socketPath":"/run/codex-team/app-server.sock"}`.
- **Grok Build** uses one private account home and broker per account. Keep the existing `grok-build` entry and add another `PANDA_FORCE_HARNESS_PROFILES` entry with its own ID, name, account-home path and private `credentialSocket`. Mount the second broker directory read-only in the application. Use the same UID/GID for the broker and its client.
- **ZCode** profiles bind a provider and model. The Compose example supplies two read-only account files. Both may use the same model, or each may select a model declared in its provider file.
- **Antigravity** uses a separate writable `accountHome` and matching Google login for each profile. Add another entry to `PANDA_FORCE_ANTIGRAVITY_HARNESS_PROFILES` and mount a separate directory at its container path. Complete the native login with that path as `HOME`.

## Antigravity CLI on Rocky 9

The public image includes a launcher. Adding a local Antigravity runtime or running `agy acp --login` downloads Google CLI 1.6.3 once and verifies both the archive and executable. Persist `/var/lib/panda-force` to reuse the versioned cache. Other Harness types and host sockets skip installation. Google sign-in is separate.

For an offline deployment, build a personal image on a connected machine with `docker compose -f docker-compose.yml -f docker-compose.build.yml build panda-force`. Set `PANDA_FORCE_PREINSTALL_AGY=0` to defer installation. See [Google's terms](https://antigravity.google/terms/) before distributing any custom image.

To upgrade independently of PandaForce, install a compatible Linux x64 CLI on the host in a versioned directory. Mount that directory read-only into the container and set the profile's `command` to its absolute container path, for example `/opt/operator/agy/1.6.3/agy`. Check `agy acp --help` and test a separate profile before switching. Recreate the service with the same account volume. Keep the previous path for rollback.

Create a private account directory owned by `PUID`/`PGID`, export `PANDA_FORCE_ANTIGRAVITY_ACCOUNT_HOME_HOST`, and complete Google OAuth:

```sh
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.antigravity.yml \
  run --rm --no-deps -e HOME=/run/panda-antigravity-account \
  -e XDG_CACHE_HOME=/run/panda-antigravity-account/.cache --entrypoint /usr/local/bin/agy \
  panda-force acp --login
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.antigravity.yml \
  up -d --no-build --pull never panda-force
```

In **Settings → Harness Runtimes**, add the Antigravity CLI profile and verify the connection. New conversations start with **Ask for approval**; choose **Conversation settings → Permissions → Full access** and confirm to approve one-time ACP tool requests during active turns of that conversation. Host and local connections keep the operating system permissions of the running account. Returning to **Ask for approval** restores prompts on the next turn. Assistant, creation and memory sessions keep their own tool restrictions. See [Antigravity ACP permissions](https://antigravity.google/docs/ide/extensions/acp#permissions).

## Claude Code for a personal instance

Use an unmodified Claude Code CLI together with the [Claude Agent ACP adapter](https://github.com/agentclientprotocol/claude-agent-acp) (tested with adapter `0.119.2`, Claude Code `2.1.357`, ACP v1, Node.js 22+). Account homes must be owned by the PandaForce service user with mode `0700`. Claude Code profiles serve administrator conversations, subject to [Claude Code authentication and hosting terms](https://code.claude.com/docs/en/legal-and-compliance).

### Linux source installation

If Claude Code is already signed in under the service user's `~/.claude`, point `accountHome` to that directory. For a dedicated account home:

```sh
install -d -m 0700 /path/to/panda-claude-account
env HOME=/path/to/panda-claude-account \
  CLAUDE_CONFIG_DIR=/path/to/panda-claude-account/.claude \
  /path/to/claude auth login
export PANDA_FORCE_CLAUDE_CODE_HARNESS_PROFILES='[{"id":"claude-code","name":"Claude Code","command":"/path/to/claude-agent-acp","claudeCommand":"/path/to/claude","accountHome":"/path/to/panda-claude-account"}]'
```

### Docker Compose

Prepare a host tools directory containing `npm install --ignore-scripts --save-exact @agentclientprotocol/claude-agent-acp@0.119.2` and the matching Linux `claude` binary, then set `PANDA_FORCE_CLAUDE_CODE_TOOLS_HOST` and `PANDA_FORCE_CLAUDE_CODE_ACCOUNT_HOME_HOST` (owned by `PUID`/`PGID`):

```sh
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.claude-code.yml \
  run --rm --no-deps -e HOME=/run/panda-claude-account \
  -e CLAUDE_CONFIG_DIR=/run/panda-claude-account/.claude \
  --entrypoint /opt/panda-claude-code/claude panda-force auth login
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.claude-code.yml up -d
```

### Image layer for Claude Code

Run `node scripts/build/claude-runtime.mjs prepare /path/to/context/tools` (Node.js 22+) using `scripts/build/claude-tools/runtime.lock.json`, place `scripts/build/claude-runtime.mjs` beside `tools`, and build both targets of `scripts/build/Dockerfile.claude-bases` with `--network=none`. Set `command` to `/usr/local/bin/claude-agent-acp` and `claudeCommand` to `/usr/local/bin/claude`.

## MiniMax Code

### Docker Compose

The `0.2.32` Linux amd64 image bundles **MiniMax Code CLI 0.9.2** (`mcode`). Start with the overlay and sign in (`--region cn` for mainland China, `--region global` for international accounts):

```sh
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.minimax-code.yml up -d
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.minimax-code.yml \
  exec -e MINIMAX_DATA_DIR=/var/lib/panda-force/minimax-account panda-force sh -ec '
    umask 077
    mkdir -p "$MINIMAX_DATA_DIR"
    exec mcode login --region cn --no-browser
  '
```

Add **MiniMax Code** in **Settings → Harness Runtimes** and run **Check connection**.

### Host CLI or custom container builds

Install the official [MiniMax Code CLI](https://github.com/MiniMax-AI/minimax-code/blob/main/docs/installation.md), sign in with a `0700` `MINIMAX_DATA_DIR`, and bridge it over a private Unix socket:

```sh
export MINIMAX_DATA_DIR=/absolute/path/to/private/minimax-account
install -d -m 0700 "$MINIMAX_DATA_DIR"
mcode login --region cn --no-browser
bun src/server/harness/host-cli.ts /run/panda-host-harness/minimax.sock -- /usr/local/bin/mcode acp
```

Add `{"id":"minimax-code","name":"MiniMax Code","kind":"minimax-code","socketPath":"/run/panda-host-harness/minimax.sock"}` to `PANDA_FORCE_HOST_HARNESS_PROFILES` (or configure `PANDA_FORCE_MINIMAX_CODE_HARNESS_PROFILES` for local/container launches). For a separate Harness process worker, add `/usr/local/bin/mcode` to `PANDA_FORCE_HARNESS_PROCESS_COMMANDS` and mount the account directory on the worker.

## Qwen Code

The `0.2.32` image bundles **Qwen Code CLI 0.30.0** (`/usr/local/bin/qwen`) speaking native ACP (`qwen --acp`). Managed launches enable safe mode and disable auto-updates, telemetry, peer messaging and workflows.

1. Copy `deploy/harness/qwen-code-provider.example.json` to a private file and place the API key alone in a separate read-only file referenced via `QWEN_CODE_API_KEY` (never embed the key in the JSON).
2. Set `baseUrl` (including `/v1`) to an OpenAI-compatible endpoint reachable from the **CLI process** (host `127.0.0.1` is not directly reachable inside a container).
3. Start with the Qwen Compose overlay:

```sh
export PANDA_FORCE_QWEN_CODE_PROVIDER_FILE=/absolute/path/provider.json
export PANDA_FORCE_QWEN_CODE_API_KEY_HOST=/absolute/path/api-key
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.qwen-code.yml up -d
```

- **Separate process worker:** Mount only the non-secret provider JSON on the web app (`PANDA_FORCE_QWEN_CODE_HARNESS_PROFILES`); mount the API key **only** on the worker (`PANDA_FORCE_QWEN_CODE_API_KEY_FILE`) and allowlist `/usr/local/bin/qwen` in `PANDA_FORCE_HARNESS_PROCESS_COMMANDS`.
- **Host CLI bridge:** Use `kind: "qwen-code"` in `PANDA_FORCE_HOST_HARNESS_PROFILES` pointing to a non-root host bridge running `/usr/local/bin/qwen --acp --safe-mode --approval-mode default`.
- **Verification:** Add the profile in **Settings → Harness Runtimes**, run **Check connection**, send a text prompt, and optionally test an image attachment if the model supports vision. For local-model token usage troubleshooting, see the [Qwen local model usage FAQ](../../panda-docs/docs/harness-runtimes.md#qwen-local-model-usage-faq).

## Host and container modes

You can combine host profiles (`PANDA_FORCE_HOST_HARNESS_PROFILES`) with container overlays using distinct profile IDs (for example `claude-host` and `claude-container`).

| Harness | Container mode | Linux host mode |
| --- | --- | --- |
| Codex | Base Compose service + `codex login --device-auth` | `codex app-server daemon start` + [shared mode](../../panda-docs/docs/installation.md#use-codex-already-installed-on-the-host) or `kind: codex` profile |
| Grok Build | `docker-compose.grok.yml` + `grok-auth` device login | `grok agent stdio` with native `GROK_HOME` + `kind: grok-build` |
| ZCode | `docker-compose.zcode.yml` + private provider JSON | `zcode app-server --stdio` + `kind: zcode` (`providerId`, `model`) |
| MiniMax Code | `docker-compose.minimax-code.yml` + `mcode login` | `mcode acp` + `kind: minimax-code` |
| Qwen Code | `docker-compose.qwen-code.yml` + provider JSON & key file | `qwen --acp --safe-mode --approval-mode default` + `kind: qwen-code` |
| Antigravity CLI | `docker-compose.antigravity.yml` + `agy acp --login` | `agy acp` with signed-in `HOME` + `kind: antigravity` |
| Claude Code | `docker-compose.claude-code.yml` + `claude auth login` | ACP adapter with `CLAUDE_CODE_EXECUTABLE` + `kind: claude-code` |

### Start a host engine

Run each host bridge as the Unix user who owns its native login. Create an owner-writable socket directory (e.g. `/run/panda-host-harness`) and set `PANDA_FORCE_HOST_HARNESS_CLIENT_UID` if the container maps to a different host UID:

```sh
# Claude Code
env CLAUDE_CODE_EXECUTABLE=/path/to/claude CLAUDE_AGENT_ACP_PROTOCOL=v1 \
  bun src/server/harness/host-cli.ts /run/panda-host-harness/claude.sock -- /path/to/claude-agent-acp

# Antigravity
env HOME=/path/to/antigravity-account \
  bun src/server/harness/host-cli.ts /run/panda-host-harness/antigravity.sock -- /path/to/agy acp

# Grok Build
env GROK_HOME=/path/to/grok-account GROK_SHARED_DAEMON=false GROK_DISABLE_AUTOUPDATER=1 \
  bun src/server/harness/host-cli.ts /run/panda-host-harness/grok.sock -- \
  /path/to/grok --no-auto-update --no-subagents agent stdio

# ZCode
env ZCODE_BUILTIN_PROVIDER_CONFIG_FILE=/path/to/zcode-builtin.json \
  ZCODE_PERSONAL_PROVIDER_CONFIG_FILE=/path/to/private-zcode-provider.json \
  bun src/server/harness/host-cli.ts /run/panda-host-harness/zcode.sock -- /path/to/zcode app-server --stdio
```

### Connect a container to host engines

Mount the socket directory read-only and map the workspace at the **exact same absolute path** on both host and container:

```sh
export PANDA_FORCE_HOST_HARNESS_SOCKET_DIR=/run/panda-host-harness
export PANDA_FORCE_HOST_HARNESS_WORKSPACE=/path/to/workspace
export PANDA_FORCE_HOST_HARNESS_PROFILES='[
  {"id":"claude-host","name":"Claude Code Host","kind":"claude-code","socketPath":"/run/panda-host-harness/claude.sock"},
  {"id":"antigravity-host","name":"Antigravity Host","kind":"antigravity","socketPath":"/run/panda-host-harness/antigravity.sock"},
  {"id":"grok-host","name":"Grok Host","kind":"grok-build","socketPath":"/run/panda-host-harness/grok.sock"},
  {"id":"zcode-host","name":"ZCode Host","kind":"zcode","socketPath":"/run/panda-host-harness/zcode.sock","providerId":"YOUR_PROVIDER","model":"YOUR_MODEL"}
]'
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.host.yml up -d
```

Keep only the profiles you operate. When host engines run under a different Linux user, grant shared-workspace group/ACL access so discovery and test probes can create temporary probe directories cleanly.

### Claude Code models and permissions

- **Custom models:** To expose an account-accessible model omitted by the ACP picker, set Claude Code's [custom model env vars](https://code.claude.com/docs/en/model-config#add-a-custom-model-option) in the bridge environment (for example `ANTHROPIC_CUSTOM_MODEL_OPTION=claude-opus-4-8` and `ANTHROPIC_CUSTOM_MODEL_OPTION_NAME="Opus 4.8"`), restart the bridge, and recheck the connection.
- **Permissions:** **Conversation settings → Permissions** exposes Manual approval, Accept edits, Plan, Claude Auto, Deny unapproved actions and Full access (`bypassPermissions`, which requires confirmation and is suppressed when running as root outside a sandbox). See [Claude Code permission modes](https://code.claude.com/docs/en/permissions#permission-modes).

## Multiple named instances and system connectors

**Settings → Harness Runtimes** groups discovered runtime sources (container/process, configured host socket, remote) so administrators can create, test, edit, enable/disable and delete named instances independently.

- **Model connectors:** Add and test a Codex Responses or Qwen Chat Completions provider in **Tools → Connectors**, then attach it when creating a compatible runtime instance. See `plugins/connectors/README.md` for approved model base URL rules.
- **Git connectors:** Add a Git repository connector in **Tools → Connectors** (confirming observed SSH host fingerprints), then choose **Add → Add connector** in a project conversation to prepare a managed checkout under `code/<repository>` without mounting host SSH keys into the container.

### Antigravity host applications and model configuration

For creation, assistants and project memory, set `applicationSocketPath` on the Antigravity host profile in `PANDA_FORCE_HOST_HARNESS_PROFILES`. Keep the existing chat socket separate. Run a second per-connection listener as the signed-in host user with a mode 0600 Unix socket, systemd `Accept=yes`, `StandardInput=socket`, `StandardOutput=inherit` and stderr sent to the journal. Invoke `node /opt/panda/antigravity-host.mjs /absolute/path/to/agy /shared/workspace/root` with the script from this directory. Supply additional shared roots as separate arguments. Mount workspace roots at identical paths on the host and in PandaForce. The scoped listener uses the task agent and its temporary MCP socket. Keep the account directory on the host.

Add the runtime under Settings → Harness Runtimes. Select a discovered model, enable creation and save. Ordinary conversation approvals apply from the next turn. Application tasks automatically grant only the tools supplied by their task handler. Adding another tool requires a matching definition and executor in that handler.

Maintain exact model IDs in `src/server/harness/creation-capabilities.json`. To override individual fields, set `PANDA_FORCE_MODEL_CAPABILITIES` to JSON such as `{"antigravity:example-id":{"imageInput":false,"tools":true,"text":true}}` and restart PandaForce. Unknown IDs use negotiated runtime capabilities. An override cannot supply missing transport or rendering features. Check image understanding separately from native image generation and verify new aliases with the actual provider.

See [Gemini vision](https://ai.google.dev/gemini-api/docs/image-understanding), [Gemini image generation](https://ai.google.dev/gemini-api/docs/image-generation), [Claude vision](https://platform.claude.com/docs/en/build-with-claude/vision) and [GPT-5.4](https://developers.openai.com/api/docs/models/gpt-5.4).

### Native Antigravity images

For the host listener, build the image helper beside the installed listener script with `bun build src/server/harness/adapters/antigravity-image-cli.ts --target=node --outfile=/opt/panda/image.mjs`. Set both scripts readable by the listener user. Local and container profiles use the same helper directly with their configured account home.

PandaForce checks login and the CLI stream's actual tool list without requesting a picture. The registry version 1.0.0 identifies the image adapter protocol. Discovery is cached for up to five minutes per model. The adapter requires a successful generate_image event and one original file in the corresponding conversation directory. It supports text-to-image. Choose an external executor in the image menu to override native generation. A failed native request never triggers a second provider automatically.
