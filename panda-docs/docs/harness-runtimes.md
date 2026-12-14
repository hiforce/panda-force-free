---
title: Harness Runtimes
---

PandaForce 0.2.21 supports **multiple Harness Runtimes**. Each runtime binds a native CLI engine and its account connection, exposing that engine's model catalog and reasoning levels. In conversations, assistants/Bots and supported creation settings, pick **Harness Runtime → model → reasoning level**.

The published Rocky Linux 9 (`linux/amd64`) image bundles **five Harness CLIs** (**Codex CLI 0.177.4**, **Grok Build 1.0.112**, **ZCode CLI 0.18.0**, **MiniMax Code CLI 0.8.8** and **Qwen Code CLI 0.30.0**) alongside Miniforge3 / Conda 26.9.4 and the creative toolchain. Optional host and container profiles also support **Claude Code** and **Antigravity CLI**.

For task runtimes, editable documents and media renderers, see [Creation on a self-hosted instance](self-hosted-creation.md).

## Supported runtimes at a glance

| Engine | Bundled in `0.2.21` | Container setup | Linux host setup |
| --- | --- | --- | --- |
| **Codex CLI** (`0.177.4`) | Yes | Standard Compose service + `codex login --device-auth` | Host daemon via [shared mode](installation.md#use-codex-already-installed-on-the-host) or named `codex` socket profile |
| **Grok Build** (`1.0.112`) | Yes | `docker-compose.grok.yml` + device login in `grok-auth` | `grok agent stdio` with native `GROK_HOME` via socket bridge |
| **ZCode CLI** (`0.18.0`) | Yes | `docker-compose.zcode.yml` + private provider JSON | `zcode app-server --stdio` with host provider JSON |
| **MiniMax Code** (`0.8.8`) | Yes | `docker-compose.minimax-code.yml` + `mcode login` | `mcode acp` via private Unix socket bridge |
| **Qwen Code** (`0.30.0`) | Yes | `docker-compose.qwen-code.yml` + provider JSON & API key file | `qwen --acp` via private Unix socket bridge |
| **Claude Code** | Optional | `docker-compose.claude-code.yml` + CLI, ACP adapter & account home | ACP adapter (`CLAUDE_CODE_EXECUTABLE`) as signed-in host user |
| **Antigravity CLI** | Optional | `docker-compose.antigravity.yml` + `agy` Google sign-in | `agy acp` using the host user's Google-signed-in `HOME` |

## Install the matching release

Clone the `main` branch for the installation configuration and start the published `hiforceai/panda-force:0.2.26` image:

```bash
git clone --branch main --depth 1 https://github.com/hiforce/panda-force-free.git
cd panda-force-free
docker compose pull panda-force
docker compose up -d --no-build
```

Open [http://localhost:8899](http://localhost:8899), create the administrator account and choose SQLite or MySQL. Application login and model-provider logins are completely separate. Docker with Compose is sufficient—no host CLI daemon or Kubernetes is required.

<div className="base-image-table">

| Component | Purpose | Persistent state |
| --- | --- | --- |
| `panda-force` | Web/API service, Codex app-server and on-demand ACP engine processes | Application state, Codex account/session volume and workspace volume |
| Optional `grok-auth` | Owns the Grok account and handles native credential renewal | Dedicated private Grok account volume |
| Optional `grok-auth-socket-init` | One-time UID/GID preparation for named Grok account and socket volumes | Runs before `grok-auth`; performs no model execution |

</div>

## Enable Codex

```bash
docker compose exec -it panda-force codex login --device-auth
docker compose restart panda-force
```

The standard Compose file persists `CODEX_HOME=/home/codex/.codex`. See [Model providers](model-providers.md) for custom OpenAI Responses-compatible providers, or [shared-mode installation](installation.md#use-codex-already-installed-on-the-host) to reuse an existing host Codex daemon.

## Enable Grok Build with managed account renewal

From the same checkout, add the Grok overlay—all three services default to the same `0.2.21` image:

```bash
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml pull
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml up -d
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml \
  run --rm grok-auth grok --no-auto-update login --device-auth
```

Complete device login, then open **Settings → Harness Runtimes → Grok Build**. Run **Check connection** and optionally use the **hi** test to send a small real request using your account. If an existing installation's catalog does not list Grok yet, click **Add**, choose the installed Grok Build profile and save.

- **Automatic renewal:** `grok-auth` owns the refresh credentials and uses the native CLI to refresh near-expiry tokens automatically—no host SSH or tmux session is needed.
- **Least-privilege isolation:** `panda-force` mounts only the private broker socket and hands each isolated agent an access-only snapshot.
- **Host account option:** Named volumes work on both Linux and Docker Desktop. On Linux, you can instead bind an existing account directory with `PANDA_FORCE_GROK_ACCOUNT_HOME_HOST` (pre-owned by the configured `PUID`/`PGID` with private permissions).

For broker architecture and systemd unit details, see [deploy/harness/README.md](https://github.com/hiforce/panda-force-free/blob/main/deploy/harness/README.md).

## ZCode

The `0.2.21` image bundles **ZCode CLI 0.18.0** for streaming conversations, visible thinking/tool activity, approvals and session resumption.

1. Copy the [example provider file](https://github.com/hiforce/panda-force-free/blob/main/deploy/harness/zcode-provider.example.json) to a private path outside your checkout, fill in your BigModel Coding Plan key, and ensure the container user can read it.
2. Start PandaForce with the ZCode overlay (keep any existing overlays such as Grok):

   ```sh
   export PANDA_FORCE_ZCODE_PROVIDER_FILE="$HOME/.config/panda-force/zcode-provider.json"
   docker compose -f docker-compose.yml -f deploy/harness/docker-compose.zcode.yml up -d --no-build
   ```

3. Open **Settings → Harness Runtimes → Add**, select the ZCode profile, save, and verify the connection.

The provider file is mounted read-only. Plan usage is tracked on your provider's account page.

## MiniMax Code

The `0.2.21` image bundles **MiniMax Code CLI 0.8.8** (`mcode`). Follow the [MiniMax Code Compose setup](https://github.com/hiforce/panda-force-free/blob/main/deploy/harness/README.md#minimax-code) and authorize your account in the browser:

- Mainland China: `mcode login --region cn --no-browser`
- International: `mcode login --region global --no-browser`

Account state is stored in its own persistent directory. Open **Settings → Harness Runtimes**, add **MiniMax Code**, run **Check connection**, and choose it in a conversation.

- The M4 reasoning picker offers the model default plus five explicit levels: `low`, `medium`, `high`, `xhigh` and `max`.
- Tool approval defaults to manual; enabling **Full access** requires explicit confirmation in the conversation.

## Qwen Code

The `0.2.21` image bundles **Qwen Code CLI 0.30.0**, speaking native ACP (`qwen --acp`) with visible reasoning, image input, session resumption and unified permission modes. See [Qwen Code setup](https://github.com/hiforce/panda-force-free/blob/main/deploy/harness/README.md#qwen-code) for Compose, process-worker and host-bridge instructions.

### Qwen mid-turn steering

You can send a follow-up instruction while Qwen Code is still working on an active turn through the shared Harness steering interface. PandaForce tracks delivery receipts so steering messages are applied safely without duplicating completed turns.

During an observed tool call or approval, PandaForce waits for the runtime's safe input boundary instead of deliberately interrupting the tool. If the input cannot be drained within the bounded wait or the turn ends, it is not silently sent as a new turn. Uncertain deliveries are not automatically replayed. See the visible delivery status before submitting again. Text steering and the tool-approval scenario have been verified against the pinned CLI; inline-image steering requires separate model-specific verification, and file-link attachments are not supported by this native mid-turn protocol. Include unsupported attachments in a normal next turn.

### Qwen local model usage FAQ

**Why is token usage missing with a local OpenAI-compatible model?**

1. **Check provider settings:** Start from the [Qwen provider example](https://github.com/hiforce/panda-force-free/blob/main/deploy/harness/qwen-code-provider.example.json). Use a `baseUrl` (including `/v1`) reachable from the CLI/container, the exact server model ID, and a separate private API key file. Set context window and max output limits to match the model server (these limits are separate from actual token consumption).
2. **Ensure the server/gateway emits `usage`:** Qwen Code 0.30.0 already sends `stream: true` and `stream_options: { "include_usage": true }`. Your inference server and any proxy must preserve the final streamed usage chunk:

   ```json
   {"choices":[],"usage":{"prompt_tokens":1200,"completion_tokens":100,"total_tokens":1300}}
   ```

   PandaForce aggregates measured usage from Qwen ACP notifications without double-counting context occupancy or requiring telemetry opt-in.
3. **Verify on a new turn:** Complete a new conversation turn and check the usage panel. If the upstream server omits counters, PandaForce leaves usage unreported rather than guessing, and earlier turns without recorded counters are not reconstructed retroactively.

_Tip:_ A slow first image turn is usually caused by prefilling system instructions, tool schemas and image tokens—inspect model-server timing (queueing vs. prefill vs. generation) before tuning context or GPU settings.

Preserve cache and reasoning counters when provided. Model-server metrics are optional for latency diagnosis; do not log private prompts or API keys.

## Use several named runtimes

A profile identifies the engine, executable and account connection. A runtime is the named choice shown in the composer. Open **Settings → Harness Runtimes → Add**, choose an installed profile, and give it a recognizable name such as **ZCode Work** or **Grok Research**. You can assign its allowed users and supported defaults, check its connection and choose it by name when composing. In a new project conversation, save the model before sending the first message.

Use an independent account connection for each separate account. Give profiles unique IDs across all providers and keep those IDs during upgrades. An existing runtime can retain its ID when renamed.

| Engine | Separate account connection |
| --- | --- |
| Codex | A distinct app-server Unix socket and account home for each additional profile |
| Grok Build | A distinct private account home and broker socket per account |
| ZCode | A private read-only provider JSON file per account and a model declared in that file |
| Antigravity | A distinct writable account home and operator-provided CLI for each Google login |

Keep all enabled overlays in the same Compose command and use the same project name across upgrades. The [two-ZCode example](https://github.com/hiforce/panda-force-free/blob/v0.2.3/deploy/harness/README.md#run-two-zcode-profiles-alongside-codex-and-grok) runs alongside Codex and Grok. The same guide lists the JSON keys and container mounts for additional profiles.

## Antigravity CLI

The optional ACP adapter uses Google's native `agy acp` process for conversations. Use the [operator build and sign-in guide](https://github.com/hiforce/panda-force-free/blob/v0.2.3/deploy/harness/README.md#antigravity-cli-on-rocky-9) to build the pinned CLI locally, mount a private account directory and complete Google sign-in. Consult the [Antigravity terms](https://antigravity.google/terms) for your account. Google controls the models and reasoning levels visible to that account.

Antigravity asks before tool actions that require approval. In the conversation settings, choose **Auto-approve tools** for the next turn. Antigravity runs that turn with its native permission override. The application container and its mounts still define which resources the process can access.

## Choose host or container mode

Use **container mode** for a self-contained installation, or **Linux host mode** to reuse engines and logins already configured on your machine. Both modes can run side by side under distinct profile IDs.

- For host mode, Codex connects via its native daemon socket; other stdio engines connect through the private Unix socket bridge (`src/server/harness/host-cli.ts`).
- Set `PANDA_FORCE_HOST_HARNESS_PROFILES` to a JSON array of profiles with unique `id`, `name`, `kind` (`codex`, `grok-build`, `zcode`, `antigravity`, `claude-code`, `minimax-code`, `qwen-code`) and absolute `socketPath`.
- Use `deploy/harness/docker-compose.host.yml` to mount the socket directory read-only and map the shared workspace to the **same absolute path** on both host and container.

For full host-bridge commands, Claude Code custom model options (`ANTHROPIC_CUSTOM_MODEL_OPTION`) and permission modes, see [Host and container modes](https://github.com/hiforce/panda-force-free/blob/main/deploy/harness/README.md#host-and-container-modes).

## Runtime instances and connectors

Use **Settings → Harness Runtimes** to review connection source, default model, status and the default runtime. Select **Add runtime** and a discovered profile; host-socket, application-process/container and remote profiles are available when configured by the administrator. Edit connection defaults, model/reasoning and availability in grouped settings. The message test is a real small provider request; the default runtime cannot be disabled or deleted.

For independent Codex Responses or Qwen Chat Completions model access, open **Tools → Connectors** (`/tools/connectors`), register and test an approved model service, then select its compatible connector when adding the runtime. Connection endpoints are installation-admin allowlisted; never embed provider keys in source. Git connectors support HTTPS and SSH (review the observed host key before saving). In a project conversation choose **Add → Add connector** to prepare the approved repository under the project's own code directory; existing work is preserved. See the [configuration examples](https://github.com/hiforce/panda-force-free/blob/main/deploy/harness/README.md#multiple-named-instances-and-system-connectors).

## Configure creation capabilities

Open **Settings → Harness Runtimes**, edit a named instance, and expand **Creation capabilities**:

- Toggle **Use for creation** to make a supported runtime (such as local Qwen Code 0.30.0 or a compatible local model connector) selectable in the creation composer. Existing conversation settings are unaffected.
- Enable **Image understanding** only when the selected model genuinely supports image input.
- Creation uses scoped local application tools for documents, presentations and web pages; native image or video rendering still requires a verified renderer or media executor. Host sockets that cannot reach the scoped local MCP endpoint remain conversation-only.

## Verify images, switch engines and preserve accounts

Verify the installed toolchain and CLI versions inside the container:

```bash
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml config --images
docker compose exec panda-force codex --version
docker compose exec panda-force grok --no-auto-update --version
docker compose exec panda-force panda-tools doctor
```

- **Switching engines in a conversation:** Wait for the active turn to finish, then pick another runtime. PandaForce hands over selected context and keeps all files in the workspace.
- **Upgrades & overrides:** `PANDA_FORCE_IMAGE` overrides both `panda-force` and the Grok helpers together (including private registries or digests); `PANDA_FORCE_PULL_POLICY` controls pulls. Keep your Compose project name and named volumes when upgrading, and back up application state, model accounts and workspaces beforehand.

## Source development

Developers building custom images can follow the [container build guide](building.md#development-container), including its Grok overlay instructions.

## Optional creation executors

Run the media, Harness process and terminal workers when you want to configure creation executors. Use the following overlays with the same Compose project and state volumes as your existing installation.

```bash
export PANDA_FORCE_IMAGE=hiforceai/panda-force:0.2.26
export PANDA_FORCE_MEDIA_WORKER_IMAGE="$PANDA_FORCE_IMAGE"
export PANDA_FORCE_HARNESS_PROCESS_IMAGE="$PANDA_FORCE_IMAGE"
export PANDA_FORCE_TERMINAL_WORKER_IMAGE="$PANDA_FORCE_IMAGE"

docker compose -f docker-compose.yml \
  -f docker-compose.media-worker.yml \
  -f docker-compose.harness-process.yml \
  -f docker-compose.terminal-worker.yml \
  -f docker-compose.creation-media.yml up -d
```

Open **Executors** in the sidebar to choose a provider and a model. Manage reusable provider credentials under **Settings → Credentials**. CLI executors require the provider package and its approved configuration on the media worker.
