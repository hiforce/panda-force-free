<p align="center">
  <img src="./panda-docs/static/img/readme-hero-en.svg" width="1200" alt="PandaForce — Small panda. Big ideas. Create with skills. Put Bots to work." />
</p>

<p align="center">
  <a href="https://github.com/hiforce/panda-force-free/tree/v0.2.34"><img src="https://img.shields.io/badge/Release-v0.2.34-2496ED" width="105" height="20" alt="Release v0.2.34" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/hiforce/panda-force-free?label=License" alt="MIT license" /></a>
  <a href="./src"><img src="https://img.shields.io/badge/TypeScript%20%2B%20JS-3178C6?logo=typescript&amp;logoColor=white" alt="Languages: TypeScript and JavaScript" /></a>
  <a href="https://hub.docker.com/r/hiforceai/panda-force/tags"><img src="https://img.shields.io/badge/Docker-Linux%20amd64-2496ED?logo=docker&amp;logoColor=white" alt="Docker Hub image for Linux amd64" /></a>
  <a href="./panda-docs/docs/harness-runtimes.md"><img src="https://img.shields.io/badge/Protocols-ACP%20%2B%20JSON--RPC-6E56CF" alt="Runtime protocols: ACP and JSON-RPC" /></a>
</p>

<p align="center"><a href="./README-zh.md">简体中文</a> · <a href="#what-you-can-do">Overview</a> · <a href="#try-a-creation">Try a creation</a> · <a href="#quick-start">Quick start</a> · <a href="#meet-your-bot">Bots</a> · <a href="#panda-cli">Panda CLI</a> · <a href="./panda-docs/docs/features.md">All features</a></p>

PandaForce is a self-hosted AI workspace with a friendly kung-fu panda at its heart. Create illustrations, slides, web pages and documents with reusable skills, run multiple AI coding engines side by side, and put repeatable work behind a durable Bot API.

**Current release:** `v0.2.34` · [Release notes](./RELEASE_NOTES.md)

When you turn on project memory for a conversation, you can now choose whether to include earlier completed turns.

This release also improves image previews, reduces duplicate history requests and keeps the selected runtime and model visible when reopening a conversation. The shared AI core is included with separate browser and server entry points.

The model now decides which events, photos and confirmations to remember. Failed attempts no longer save the original request.

Review SSH commands before execution and choose whether to save key AI conclusions in project memory.

Manage project repositories, reuse Git credentials and track model spending. [Git setup](./panda-docs/docs/installation.md#project-git-checkouts)

## What you can do

- **Skills & Creative Studio** — Turn prompts and source notes into finished images, editable PPTX decks, standalone HTML pages, silent motion graphics and rich-text documents. Browse, install and compose compatible skills instead of starting from a blank prompt.
- **Multiple Harness Runtimes** — Run **Codex CLI**, **Grok Build**, **ZCode**, **MiniMax Code**, **Qwen Code**, and optional host or container setups for **Claude Code** and **Antigravity** under one interface. Switch engines between turns while keeping files and selected context in the workspace.
- **Bots & Automation** — Give a panda its own name, avatar, instructions and scoped API key. Combine ongoing chat, RSS/Gmail/Slack workflows and an idempotent external task API with human review and failure recovery.
- **Projects & Knowledge** — Keep conversations, documents, workspace files, sources, search and memory connected inside persistent project folders across desktop and mobile (English, Simplified Chinese, Hong Kong Traditional Chinese and Taiwan Traditional Chinese).

“Learning kung fu” means expanding reusable skills, plugins and tools—not silently retraining models. Bring your own model credentials and enable only the capabilities your workflow needs. [Skills](./panda-docs/docs/features.md#skills-and-skill-packages) · [Plugins](./panda-docs/docs/features.md#templates-themes-and-extensions) · [Model configuration](./panda-docs/docs/model-providers.md) · [Explore all features →](./panda-docs/docs/features.md)

<details>
<summary><strong>Screenshots: conversations, project memory, skills and documents</strong></summary>

_Captured from source with fictional demo data._

**A skill for your next creative move**

![PandaForce skills library, rendered with fictional demo data](./panda-docs/static/img/skills-en.webp?v=readme-20261119)

**A focused space for your words**

![PandaForce project document editor, rendered with fictional demo data](./panda-docs/static/img/documents-en.webp?v=readme-20261119)

**Keep creating on your phone**

<img src="./panda-docs/static/img/mobile-en.webp?v=readme-20261119" width="320" alt="PandaForce document reading on mobile" />

**Work with coding agents on desktop and mobile**

![PandaForce desktop conversation with fictional demo data](./panda-docs/static/img/conversation-en.webp)

<img src="./panda-docs/static/img/conversation-mobile-en.webp" width="320" alt="PandaForce coding conversation on mobile" />

**Explore project memory**

[Project memory guide](./panda-docs/docs/project-memory.md) · [Offline atlas demo](./panda-docs/static/demos/project-memory-atlas.html) (download and open in a browser).

![Example memory atlas showing related project records and their source notes](./panda-docs/static/img/project-memory-atlas-en.webp)

</details>

## Try a creation

### “Introduce Greek history—as a comic.”

Open **Create**, pick **Knowledge Illustration Brief** (`science-illustration`), ask for an image, and give it a subject:

> Introduce Greek history as an eight-panel comic, with a date, heading and one-line explanation in each panel. Use English labels and dialogue.

<p align="center">
  <a href="./panda-docs/static/img/greek-history-comic-en.png"><img src="./panda-docs/static/img/greek-history-comic-en.png" width="600" alt="An AI-created eight-panel English comic about Greek history, from the Aegean civilizations to the modern republic" /></a>
</p>

_Original AI-generated illustration created for this README. Click for the full PNG. Review generated educational content before reuse._

Keep refining the same creation in follow-up turns—conversation history and versions stay linked:

> Make the dialogue more playful. Keep the timeline and use larger text.

The skill structures the story and visual brief, while your configured model and rendering tools produce the finished artifact rather than a text-only outline. Try the same flow for timelines, slide decks or landing pages:

| What you want               | What you keep                                      |
| --------------------------- | -------------------------------------------------- |
| Illustration or infographic | Image preview and original image file              |
| Presentation                | Editable PPTX and available preview                |
| Web page                    | Self-contained HTML source and isolated preview    |
| Motion graphic              | Silent MP4 built from supported visual scenes      |
| Writing or research         | Editable document with linked sources when supplied |

Available outputs depend on your configured model and rendering tools. Video currently produces **silent motion graphics**, not general text-to-film generation.

## Quick start

Clone the **`main` branch** for the installation files and run **`hiforceai/panda-force:0.2.34`** (**Linux amd64**, Rocky Linux 9). The published image bundles **Codex CLI 0.180.0**, **Grok Build 1.0.116**, **ZCode CLI 0.18.4**, **MiniMax Code CLI 0.9.2**, **Qwen Code CLI 0.30.0**, **Miniforge3 / Conda 26.9.4**, Bun, Node.js, Python, LibreOffice, PDF/OCR, fonts, Chromium and FFmpeg. You only need Git and Docker with Compose on the host.

```bash
git clone --branch main --depth 1 https://github.com/hiforce/panda-force-free.git
cd panda-force-free
docker compose pull panda-force
docker compose up -d --no-build
docker compose logs panda-force
```

The supplied Compose configuration defaults to **8 GiB** of shared memory at `/dev/shm`. Override `PANDA_FORCE_SHM_SIZE` in `.env` if needed, or use `--shm-size=8g` when running the image directly. The limit is not an upfront RAM reservation; actual usage counts toward available container/host memory.

Open **http://localhost:8899** to create the administrator account (at least 6 characters with uppercase, lowercase and a number; check startup logs if an installation code is requested), then choose **SQLite** or **Configure MySQL**. [Installation & database guide →](./panda-docs/docs/installation.md)

**Testing `develop`?** Follow the [sign-in security and recovery guide](./panda-docs/docs/security.md) before connecting a model. The [preview instructions](./RELEASE_NOTES.md#develop) use a separate Compose project and `hiforceai/panda-force:develop`.

### Connect a Harness Runtime

In conversations, assistants and supported creation settings, pick **Harness Runtime → model → reasoning level**. Provider logins stay separate from your PandaForce administrator account.

**Codex** (built in):

```bash
docker compose exec -it panda-force codex login --device-auth
docker compose restart panda-force
```

**Grok Build** (built in, with optional automatic native credential renewal):

```bash
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml pull
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml up -d
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml \
  run --rm grok-auth grok --no-auto-update login --device-auth
```

Then open **Settings → Harness Runtimes**, verify the connection (or run the optional **hi** test), and choose your default model and effort.

| Engine | Included in image | Where to configure |
| --- | --- | --- |
| **Codex CLI** (`0.180.0`) | Yes | Built-in container login above, or [host shared mode](./panda-docs/docs/installation.md#use-codex-already-installed-on-the-host) |
| **Grok Build** (`1.0.116`) | Yes | [Grok overlay & managed renewal](./panda-docs/docs/harness-runtimes.md#enable-grok-build-with-managed-account-renewal) |
| **ZCode CLI** (`0.18.4`) | Yes | [Mount your provider JSON](./panda-docs/docs/harness-runtimes.md#zcode) |
| **MiniMax Code** (`0.9.2`) | Yes | [MiniMax Compose setup](./panda-docs/docs/harness-runtimes.md#minimax-code) |
| **Qwen Code** (`0.30.0`) | Yes | [Qwen setup](./deploy/harness/README.md#qwen-code) · [Local-model usage FAQ](./panda-docs/docs/harness-runtimes.md#qwen-local-model-usage-faq) |
| **Claude Code / Antigravity** | Optional | [Host & container Harness guide](./panda-docs/docs/harness-runtimes.md#choose-host-or-container-mode) |

Application state, model accounts and workspaces persist in separate Docker volumes (`docker compose down` preserves named volumes). Keep the same Compose project and volume names when upgrading, and configure HTTPS for remote access. [Storage & backups →](./panda-docs/docs/storage.md) · [Upgrade guide →](./panda-docs/docs/updates.md)

## Meet your Bot

A Bot is a panda with a specific role, personality, model and isolated task queue. Use **Assistant** to chat with each Bot directly, schedule RSS/Atom research or Gmail draft workflows (with optional Slack delivery), or call Bots from your own backend.

1. Open **Settings → Bot settings**, create a Bot with a stable code (such as `catalog-panda`), choose its model/avatar and define its working rules.
2. Issue an expiring **Bot access key** scoped to that Bot and store the one-time secret in your secret manager.
3. Submit tasks from your system, then inspect queues, evidence and human-review prompts in **Bots**.

![Bot configuration and personality in the real application, with fictional demo data](./panda-docs/static/img/bot-usecase-config-en.webp)

### Quick task API example

Run from the repository root with `curl`, `jq` and your scoped `BOT_KEY`:

```bash
export PANDA_URL="http://localhost:8899"
export BOT_CODE="catalog-panda"
# Export BOT_KEY from your secret manager. Do not commit it.

TASK_ID=$(curl --fail-with-body --silent --show-error \
  "$PANDA_URL/api/v1/bots/$BOT_CODE/tasks" \
  -H "Authorization: Bearer $BOT_KEY" \
  -H "Idempotency-Key: ITEM-001-v1" \
  -H "Content-Type: application/json" \
  --data-binary @examples/bots/quickstart/task.json | jq -er '.task.id')

curl --fail-with-body --silent --show-error \
  "$PANDA_URL/api/v1/bots/$BOT_CODE/tasks/$TASK_ID" \
  -H "Authorization: Bearer $BOT_KEY"

# Cancel queued or running work when no longer needed:
curl --fail-with-body --silent --show-error \
  "$PANDA_URL/api/v1/bots/$BOT_CODE/tasks/$TASK_ID/cancel" \
  -H "Authorization: Bearer $BOT_KEY" \
  -H "Content-Type: application/json" --data '{}'
```

New tasks return `202` and support idempotent retries with `Idempotency-Key`; callbacks execute only caller-declared actions against allowed destination hosts.

- **[Bot API quickstart →](./panda-docs/docs/bot-api-quickstart.md)** — Management endpoints, runnable payloads, status codes and cancellation rules.
- **[Product publishing walkthrough →](./panda-docs/docs/bot-product-publishing.md)** — End-to-end multi-stage review and publication receipt flow.
- **[Bot workspace & integrations →](./panda-docs/docs/bot-workspace.md)** — Ongoing Bot chat, RSS/Atom schedules, Gmail drafts, Slack delivery and recovery.

## Panda CLI

Drive projects, documents, skills, creations, Bot tasks, sessions and publishing from a terminal or CI:

```bash
docker compose exec panda-force panda --version
```

To run Panda CLI from your workstation, install the [Panda CLI npm package](https://raw.githubusercontent.com/hiforce/panda-force-free/panda-cli-v1.7.1/panda-docs/static/downloads/cli/hiforceai-panda-cli-1.7.1.tgz) and connect with a CLI key from **Settings → Access**. **[Read the Panda CLI guide →](./panda-docs/docs/panda-cli.md)**

## Advanced setup & developers

| Need | Where to start |
| --- | --- |
| **S3-compatible storage for originals** | [Storage guide](./panda-docs/docs/storage.md#s3-compatible-storage-for-saved-originals) — Store generated images/videos in your own S3 bucket with direct temporary signed URLs and trash recovery. |
| **Existing Codex on the host** | [Shared-mode installation](./panda-docs/docs/installation.md#use-codex-already-installed-on-the-host) — Mount the host Codex socket and matching workspace path. |
| **Persistent project folders** | [Storage guide](./panda-docs/docs/storage.md) — Configure `PANDA_FORCE_PROJECTS_ROOT` and `PANDA_FORCE_ALLOW_EXTERNAL_DIRECTORIES=false` to bound browsing. |
| **Site builds, previews or search** | Enable the `docker-compose.documents.yml`, `docker-compose.previews.yml` or `docker-compose.search.yml` overlays as needed. |
| **Private image registry** | Override images and pull policies; supply separate credentials via `docker-compose.documents.registry.yml` when required. |
| **Self-hosted S3 CDN for static assets** | [CDN build guide](./panda-docs/docs/cdn-build.md) — Serve frontend bundles from your own S3/CDN while keeping APIs and auth on the app origin. |
| **Kubernetes or multi-instance cluster** | [Kubernetes templates](./panda-docs/docs/kubernetes.md) and [cluster guide](./panda-docs/docs/cluster.md) (optional; Docker Compose is sufficient for most installs). |

### Self-hosted CI & source development

Ordinary Docker installations only need the complete application image above. If you build from source or run a self-hosted CI pipeline, use [`Dockerfile.ci`](./Dockerfile.ci) with the matched Rocky Linux 9 (`linux/amd64`) base pair:

- **Build Base:** `hiforceai/panda-force-build-base:rocky9-20261214` — compilers and pinned development dependencies.
- **Runtime Base:** `hiforceai/panda-force-runtime-base:rocky9-20261214` — production dependencies, five Harness CLIs, creative tools and Conda.

[Base image & CI guide →](./panda-docs/docs/base-images.md#use-the-published-base-pair-in-your-own-ci) · [Source development guide →](./panda-docs/docs/building.md)

## Support

[![Buy me a coffee](./panda-docs/static/img/buy-me-a-coffee.svg)](https://buymeacoffee.com/hiforce)

If PandaForce helps you, consider supporting Rocky's work. Contributions are voluntary and do not include an SLA, priority support or guaranteed response deadlines.

## License and acknowledgements

Licensed under [MIT](./LICENSE) — free for personal and commercial use, modifications and forks. Hosting, model APIs, storage and external platforms are billed separately. Maintenance is best effort. [Third-party notices](./THIRD_PARTY_NOTICES.md).

PandaForce Free is derived from the MIT-licensed [lezi-fun/codex-webui](https://github.com/lezi-fun/codex-webui). Thank you to lezi-fun and all upstream contributors. Original copyright notices are preserved in [LICENSE](./LICENSE) and [LICENSES/upstream-MIT.txt](./LICENSES/upstream-MIT.txt). PandaForce is developed independently; upstream attribution does not imply endorsement.
