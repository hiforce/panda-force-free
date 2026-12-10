<p align="center">
  <img src="./panda-docs/static/img/readme-hero-en.svg" width="1200" alt="PandaForce — Small panda. Big ideas. Create with skills. Put Bots to work." />
</p>

<p align="center">
  <a href="https://github.com/hiforce/panda-force-free/releases/tag/v0.2.20"><img src="https://img.shields.io/badge/Release-v0.2.20-2496ED" width="105" height="20" alt="Release v0.2.20" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/hiforce/panda-force-free?label=License" alt="MIT license" /></a>
  <a href="./src"><img src="https://img.shields.io/badge/TypeScript%20%2B%20JS-3178C6?logo=typescript&amp;logoColor=white" alt="Languages: TypeScript and JavaScript" /></a>
  <a href="https://hub.docker.com/r/hiforceai/panda-force/tags"><img src="https://img.shields.io/badge/Docker-Linux%20amd64-2496ED?logo=docker&amp;logoColor=white" alt="Docker Hub image for Linux amd64" /></a>
  <a href="./panda-docs/docs/harness-runtimes.md"><img src="https://img.shields.io/badge/Protocols-ACP%20%2B%20JSON--RPC-6E56CF" alt="Runtime protocols: ACP and JSON-RPC" /></a>
</p>

PandaForce is an open-source, self-hosted web workspace for **Codex**, **ZCode**, **Grok Build**, **[Google Antigravity CLI](./panda-docs/docs/harness-runtimes.md#antigravity-cli)**, **[Claude Code](./panda-docs/docs/harness-runtimes.md#choose-host-or-container-mode)**, **[MiniMax Code](./panda-docs/docs/harness-runtimes.md#minimax-code)**, and **[Qwen Code](./panda-docs/docs/harness-runtimes.md#qwen-code)**. Open a project, choose a runtime and model, and work with your coding agent in the browser. Follow tool activity, review approvals, and resume earlier sessions. To enable Antigravity in Docker, follow the guide to build the optional image and sign in with Google. Claude Code uses an operator-installed CLI and ACP adapter.

**Works in desktop and mobile browsers.** Use HTTPS and sign in to your own instance to pick up your work wherever you have a connection.

[Install with Docker Compose](#install-0220) · [Panda CLI](#panda-cli) · [Set up Harness runtimes](./panda-docs/docs/harness-runtimes.md) · [Secure remote access](./panda-docs/docs/security.md) · [简体中文](./README-zh.md)

![PandaForce desktop conversation demo showing a request to add search to Trail Notes, the test command, and the Codex reply.](./panda-docs/static/img/conversation-en.webp)

_Simulated conversation captured in the real interface. The project, messages, and test results are demo data._

<details>
<summary><strong>See the same conversation in a phone browser</strong></summary>

<img src="./panda-docs/static/img/conversation-mobile-en.webp" width="390" alt="PandaForce displaying the same coding conversation in a mobile browser" />

</details>

You can also [create illustrations, slides, web pages, and documents with skills](#create-something-fun) and [hand repeatable tasks off to Bots through the API](#meet-your-bot).

> **PandaForce 0.2.20** adds a verified Miniforge3/Conda layer to the default Rocky Linux 9 base pair, renews active Harness turn deadlines on native activity, and centralizes reviewed runtime provider registration. [Conda environments](./panda-docs/docs/base-images.md#conda-environments) · [Install](#install-0220) · [Release notes](./panda-docs/docs/releases.md#0220)

> **PandaForce 0.2.19** fixes the working directory for new sessions from the global Sessions list and recovers stale draft directories without changing existing conversations or managed projects. [Install the release image](#install-0220) · [Release notes](./panda-docs/docs/releases.md#0219)

> **PandaForce 0.2.18** adds native, in-turn Qwen Code steering with the shared Harness interface and safer delivery receipts. [Qwen steering guide](./panda-docs/docs/harness-runtimes.md#qwen-mid-turn-steering) · [Install the release image](#install-0220) · [Release notes](./panda-docs/docs/releases.md#0218)

> **PandaForce 0.2.17** restores measured session usage for local Qwen Code models and adds a [local-model usage FAQ](./panda-docs/docs/harness-runtimes.md#qwen-local-model-usage-faq). [Install the release image](#install-0220) · [Release notes](./panda-docs/docs/releases.md#0217)

> **PandaForce 0.2.16** enables supported local Qwen Code runtimes for creation, adds per-instance capability settings, and fixes creation delivery retries. [Install the release image](#install-0220) · [Release notes](./panda-docs/docs/releases.md#0216)

> **PandaForce 0.2.14** redesigns [Harness Runtime management](./panda-docs/docs/harness-runtimes.md#use-several-named-runtimes), adds independent model and Git connectors, and improves desktop/mobile instance settings. [Install the release image](#install-0220) · [Release notes](./panda-docs/docs/releases.md#0214)

> **PandaForce 0.2.13** added Qwen Code CLI 0.29.6 with native ACP, visible reasoning, image input and shared permission settings. [Release notes](./panda-docs/docs/releases.md#0213)

> **PandaForce 0.2.12** includes [MiniMax Code CLI 0.8.2](./panda-docs/docs/harness-runtimes.md#minimax-code) and fixes M4 reasoning in conversations. [Release notes](./panda-docs/docs/releases.md#0212)

> **PandaForce 0.2.11** includes Panda CLI 1.7.2, with scoped commands for projects, documents, skills, creations, assistants, sessions and publishing. [Install the release image →](#install-0220) · [Release notes →](./panda-docs/docs/releases.md#0211) · [CLI guide →](./panda-docs/docs/panda-cli.md)
>
> New creations default to documents. On mobile, the media executor uses its own icon, and sending is disabled until a required executor is available.

> **PandaForce 0.2.7** lets you send a follow-up while Codex is still working and resume eligible project chats on your shared Codex connection. Older Codex CLI conversations still open in the browser and each send shows once. This version includes geographic filters and grouping in the project memory atlas, memory recall before web lookup, configurable creation executors, and browsable storage connections. [Install the release image →](#install-0220) · [Release notes →](./panda-docs/docs/releases.md#027) · [Harness setup →](./panda-docs/docs/harness-runtimes.md)

## Project memory

Last week, you told PandaForce you’d take your family back to the Pine Loop by Cedar Creek. A few days later, you open a new chat in the same project and ask, “Which trail by Cedar Creek did I want to go back to? Is it open this weekend?”

With project memory on, PandaForce can look up the trail you mentioned before checking this weekend’s hours. If you want to see what you said at the time, look up the place or date in the **Memory atlas** and open the source message.

[See how project memory works →](./panda-docs/docs/project-memory.md) · [Offline demo](./panda-docs/static/demos/project-memory-atlas.html) (download the HTML and open it in a browser)

![Example memory atlas with 108 nodes and 273 links. The selected Pine Loop walk shows its source note and related records.](./panda-docs/static/img/project-memory-atlas-en.webp)

## Create something fun

### “Introduce Greek history—as a comic.”

Choose **Knowledge Illustration Brief** (`science-illustration`) in **Create**, ask for an image, and give it a subject:

> Introduce Greek history as an eight-panel comic, with a date, heading and one-line explanation in each panel. Use English labels and dialogue.

<p align="center">
  <a href="./panda-docs/static/img/greek-history-comic-en.png"><img src="./panda-docs/static/img/greek-history-comic-en.png" width="600" alt="An AI-created eight-panel English comic about Greek history, from the Aegean civilizations to the modern republic" /></a>
</p>

_An original AI-generated illustration created for this README. Click for the original PNG. Generated educational content should be reviewed before reuse._

Open the saved image to see the original, or keep refining the same creation:

> Make the dialogue more playful. Keep the timeline and use larger text.

The skill helps organize the story and visual brief. The configured model and rendering tools produce the image. Ask for the finished artifact: you should receive the actual image, rather than just a document describing what to draw.

You can use the same flow for “explain computer history as an illustrated timeline,” “turn these notes into slides,” or “make a landing page for this idea.” Follow-up edits stay connected through the creation identity, with the conversation and versions available together.

| What you want               | What you keep                                      |
| --------------------------- | -------------------------------------------------- |
| Illustration or infographic | An image preview and the original image file       |
| Presentation                | An editable PPTX and its available preview         |
| Web page                    | HTML source and an isolated web preview            |
| Motion graphic              | A silent MP4 made from supported visual scenes     |
| Writing or research         | An editable document and its sources when supplied |

Available output depends on configured model/tool capabilities. Video currently means **silent motion graphics**, not a general text-to-film service. Project documents can preview supported file types and offer original downloads for others.

<details>
<summary><strong>Explore the skills library, document editor and mobile view</strong></summary>

Screenshots below are freshly captured from the current source with fictional demo data. The skill library shows the current illustrated covers.

**A skill for your next creative move**

![PandaForce skills library, rendered with fictional demo data](./panda-docs/static/img/skills-en.webp?v=readme-20261119)

**A focused space for your words**

![PandaForce project document editor, rendered with fictional demo data](./panda-docs/static/img/documents-en.webp?v=readme-20261119)

**Keep creating on your phone**

<img src="./panda-docs/static/img/mobile-en.webp?v=readme-20261119" width="320" alt="PandaForce document reading on mobile" />

</details>

### Bring your own storage

Save originals locally, or configure **your own S3-compatible bucket** and select which content types use it—for example, generated images and videos. Thumbnails work without setting up image-processing rules in your bucket.

Private S3 originals use authenticated application authorization followed by **direct browser delivery through a temporary signed URL**. The file bytes travel from object storage to the browser. “Get image link” provides a reusable link with an expiry notice, valid for up to 24 hours; someone you share that link with can use it until expiry. Trash remains recoverable; permanent deletion cleans up the owned remote originals. [Storage guide →](./panda-docs/docs/storage.md#s3-compatible-storage-for-saved-originals)

## Meet your Bot

A Bot is your panda with a particular job and personality. Give it a name, avatar, role, voice and working rules. A careful product editor and a curious research assistant can use different instructions and models while keeping their task queues separate.

### Set one up

1. Go to **Settings → Bot settings**, create a Bot and choose its model, avatar and personality.
2. Set a stable code, such as `catalog-panda`, and the instructions it should follow.
3. Issue a **Bot access key**, scoped to that Bot, with an expiry date. Store the one-time secret in your integration's secret manager.
4. Submit work from your application. Inspect the queue, evidence and results in **Bots**; uncertain tasks can ask for human review.

![Bot configuration and personality in the real application, with fictional demo data](./panda-docs/static/img/bot-usecase-config-en.webp)

### Submit, query, cancel

Set `PANDA_URL`, `BOT_CODE` and `BOT_KEY` to your installation and scoped key. Run these commands from the repository root with `curl` and `jq` installed:

```bash
export PANDA_URL="http://localhost:8899"
export BOT_CODE="catalog-panda"
# Set BOT_KEY from your secret manager. Do not commit it.

TASK_ID=$(curl --fail-with-body --silent --show-error \
  "$PANDA_URL/api/v1/bots/$BOT_CODE/tasks" \
  -H "Authorization: Bearer $BOT_KEY" \
  -H "Idempotency-Key: ITEM-001-v1" \
  -H "Content-Type: application/json" \
  --data-binary @examples/bots/quickstart/task.json | jq -er '.task.id')

curl --fail-with-body --silent --show-error \
  "$PANDA_URL/api/v1/bots/$BOT_CODE/tasks/$TASK_ID" \
  -H "Authorization: Bearer $BOT_KEY"

# Cancel queued/running work when it is no longer needed.
curl --fail-with-body --silent --show-error \
  "$PANDA_URL/api/v1/bots/$BOT_CODE/tasks/$TASK_ID/cancel" \
  -H "Authorization: Bearer $BOT_KEY" \
  -H "Content-Type: application/json" --data '{}'
```

New submissions return `202`; the same idempotency key and payload return the existing task. Save `task.id` and poll the query endpoint. Cancellation is idempotent for a canceled task; finished tasks and callbacks with uncertain/in-flight external effects return `409`. Canceling a task cannot undo an external action that already happened.

#### Manage Bots

Use a signed-in application session. `POST` and `PATCH` requests also require a matching `Origin` header.

- `GET` `/api/bots` — list Bots, tasks and key metadata.
- `GET` `/api/bots/navigation` — list Bot IDs, names and avatars.
- `POST` `/api/bots` — create a Bot.
- `PATCH` `/api/bots/:id` — update a Bot's configuration.
- `POST` `/api/bots/keys` — issue a scoped key.

#### Run Bot tasks

Use a Bot access key for these endpoints.

- `POST` `/api/v1/bots/:code/tasks` — submit a task with an `Idempotency-Key` header.
- `GET` `/api/v1/bots/:code/tasks/:id` — query a task.
- `POST` `/api/v1/bots/:code/tasks/:id/cancel` — cancel a task with an empty JSON object (`{}`).

**[Management API bootstrap, runnable payloads, states and integration details →](./panda-docs/docs/bot-api-quickstart.md)**

### A practical scenario: product content review

Your product system sends verified facts for `ITEM-001`. Catalog Panda drafts a description and selects `draft_ready`, or requests review when evidence is missing. Your application reads the result, presents it for approval, and saves or publishes through its own workflow. If the source item is withdrawn while the Bot is working, it cancels the task using the endpoint above.

For a larger workflow—supplier assets, a theme brief, product details, human review and publication receipts—see the **[complete integration walkthrough](./panda-docs/docs/bot-product-publishing.md)**. Callbacks execute only actions declared by your application, with allowed destination hosts. A model decision alone is not proof of publication.

**Assistant is your Bot hub.** Manage Bots in a compact list, then choose a sidebar avatar to open that Bot’s ongoing conversation. Human chat and background tasks use separate context. Add RSS/Atom research or Gmail draft workflows, keep results in a private channel (30 days by default), and optionally deliver through a verified Slack connection. Automatic email replies require an explicit sender policy and limit. [Conversations, schedules, connections and recovery →](./panda-docs/docs/bot-workspace.md)

## Teach your panda new moves

- **Skills** package a repeatable method: instructions, resources and parameters for writing, research or visual creation. Browse, install and combine compatible skills instead of starting from an empty prompt each time.
- **Plugins and tools** add capabilities through supported extension contracts, with versioning and explicit access. A skill describes how to work; a configured tool performs the action.
- **Bots** put a chosen personality and working rules behind an integration API, with durable tasks, human review and recovery.
- **Projects and knowledge** keep source material, conversations, documents and saved artifacts connected so you can keep refining the work.

“Learning kung fu” means adding and improving these reusable capabilities—not silently retraining a model. Bring your own model credentials and enable the tools your workflow needs. [Skills](./panda-docs/docs/features.md#skills-and-skill-packages) · [Plugins](./panda-docs/docs/features.md#templates-themes-and-extensions) · [Model configuration](./panda-docs/docs/model-providers.md)

PandaForce also includes streaming AI conversations and coding, a terminal for administrators, rich-text documents, publishing adapters, source-based knowledge workflows and search. Desktop and mobile layouts support English, Simplified Chinese, Hong Kong Traditional Chinese and Taiwan Traditional Chinese. **[Explore all features and prerequisites →](./panda-docs/docs/features.md)**

## Multiple Harness Runtimes

The 0.2.20 image contains **Codex CLI 0.171.0**, **Grok Build 1.0.89**, **ZCode CLI 0.17.1**, **MiniMax Code CLI 0.8.2**, and **Qwen Code CLI 0.29.6**. In conversations, assistants/Bots and supported creation settings, choose **Harness Runtime → model → reasoning level**. Finish the current turn before switching a conversation; selected context is handed over and files remain in the workspace. See the [multi-runtime guide](./panda-docs/docs/harness-runtimes.md#use-several-named-runtimes) for account isolation and the optional Antigravity setup.

Codex starts through the application's app-server connection. Grok uses on-demand ACP processes; its optional account service handles native credential renewal. No host Grok/tmux session is required. Provider logins remain separate from the PandaForce administrator. [Container roles, login, persistence and recovery →](./panda-docs/docs/harness-runtimes.md)

In **Settings → Harness Runtimes**, add, edit, test and manage named instances with clear connection status and grouped settings. Use **Tools → Connectors** to configure a trusted Git repository or an independent model provider; compatible Codex and Qwen runtimes can select the model connector during creation. [Runtime and connector configuration →](./panda-docs/docs/harness-runtimes.md#runtime-instances-and-connectors)

### FAQ: Qwen Code with a local model — why is token usage missing?

- **Connect the model:** use the [Qwen provider example](./deploy/harness/qwen-code-provider.example.json) and the [Qwen runtime setup](./deploy/harness/README.md#qwen-code). Set the OpenAI-compatible `baseUrl` (including `/v1`) to an address reachable from the CLI/container, use the server's exact model ID, and supply the API key through its separate private file. Set the context window and output limit to values the model server actually supports.
- **Enable real usage at the provider:** Qwen Code 0.29.6 already requests streaming with `stream_options.include_usage: true`. The model server and any gateway must preserve the final streamed `usage` fields (`prompt_tokens`, `completion_tokens`, `total_tokens`). No additional PandaForce statistics switch or Qwen telemetry opt-in is required.
- **Verify in a new turn:** after updating to a version containing the Qwen usage fix, complete a new conversation turn and check its usage panel. If the provider omits counters, PandaForce cannot infer exact usage. Earlier turns without recorded counters are not automatically reconstructed. [Detailed troubleshooting →](./panda-docs/docs/harness-runtimes.md#qwen-local-model-usage-faq)

## Install 0.2.20

The default image also includes **Miniforge3 / Conda 26.9.4** for opt-in project-local environments. The default creative Python remains unchanged. [Workspace environment guide →](./panda-docs/docs/base-images.md#conda-environments)

Clone the **`main` branch** for the installation configuration and run **`hiforceai/panda-force:0.2.20`** for **Linux amd64**. The image uses **Rocky Linux 9** and includes five Harness CLIs, Bun, Node.js, Python, Office, PDF/OCR, fonts, image/research/writing libraries, Chromium and FFmpeg. The host needs Git and Docker with Compose. [Base image contents and purpose →](./panda-docs/docs/base-images.md)

```bash
git clone --branch main --depth 1 https://github.com/hiforce/panda-force-free.git
cd panda-force-free
docker compose pull panda-force
docker compose up -d --no-build
docker compose logs panda-force
```

Open **http://localhost:8899** and create the administrator. The password requires at least six characters including uppercase, lowercase and a number. If requested, read the installation code from the container startup logs. Choose **SQLite** or **Configure MySQL** after bootstrap. [Installation and database selection →](./panda-docs/docs/installation.md)

**Codex account:**

```bash
docker compose exec -it panda-force codex login --device-auth
docker compose restart panda-force
```

**Grok Build account and automatic native renewal:** add the version-matched account-service overlay, then complete device login:

```bash
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml pull
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml up -d
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml \
  run --rm grok-auth grok --no-auto-update login --device-auth
```

Open **Settings → Harness Runtimes**, check Grok Build, and select its model/effort. The explicit **hi** test sends a real small request using your model account. The application and Grok helper services use the same 0.2.20 image by default. [Detailed setup and account volumes →](./panda-docs/docs/harness-runtimes.md)

**MiniMax Code account**

The image already includes `mcode` and `mcode-tools`. [Enable the Compose overlay and authorize your account](./panda-docs/docs/harness-runtimes.md#minimax-code) before selecting MiniMax Code in a conversation.

**Qwen Code conversation runtime**

The image includes `qwen`. [Configure the provider and enable the Compose overlay](./panda-docs/docs/harness-runtimes.md#qwen-code), then add Qwen Code in Harness Runtimes. The selected model determines image input and available reasoning settings.

**ZCode conversation runtime (experimental)**

The image already includes the ZCode CLI. Use the optional Compose configuration to mount your provider JSON, then add a runtime in **Settings → Harness Runtimes**. Default installations can skip this setup. [Configuration steps →](./panda-docs/docs/harness-runtimes.md#zcode)

State, Codex login, Grok account and workspace files persist in separate Docker volumes. Keep the same Compose project/volume names when upgrading and check `.env` for an old `PANDA_FORCE_IMAGE` override. `docker compose down` preserves named volumes. The default port binds to localhost; configure your own HTTPS entry for remote access. [Storage and backups →](./panda-docs/docs/storage.md)

## Panda CLI

Use the `panda` command to work with projects, documents, skills, creations, Bot tasks, sessions and publishing from a terminal or CI.

```bash
docker compose exec panda-force panda --version
```

To use Panda CLI from your workstation, install the [Panda CLI npm package](https://raw.githubusercontent.com/hiforce/panda-force-free/panda-cli-v1.7.2/panda-docs/static/downloads/cli/hiforceai-panda-cli-1.7.2.tgz) and use your existing CLI key. You can issue a key in **Settings → Access**. The guide covers connecting with your existing key, making a first query, automation, recovery and the complete command list. **[Read the Panda CLI guide](./panda-docs/docs/panda-cli.md)**.

## Developer documentation

For source contributions and custom images, use the [development guide](./panda-docs/docs/building.md). The [base image guide](./panda-docs/docs/base-images.md) covers tool contents, dependency maintenance and custom registries.

## Optional services and configuration

| Need                                        | Where to start                                                                                                                                                                                                                                     |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing Codex on the host                  | [Shared-mode installation](./panda-docs/docs/installation.md#use-codex-already-installed-on-the-host); mount the service socket and workspace, not just authentication files.                                                                      |
| Persistent project folders                  | [Storage](./panda-docs/docs/storage.md); `PANDA_FORCE_PROJECTS_ROOT` sets the root, and `PANDA_FORCE_ALLOW_EXTERNAL_DIRECTORIES=false` limits directory/session browsing to it.                                                                    |
| Website builds, document previews or search | Use the relevant `docker-compose.documents.yml`, `docker-compose.previews.yml` and `docker-compose.search.yml` overlays and configure the corresponding services.                                                                                  |
| Your own registry                           | Override images/pull policies; supply separately managed credentials with `docker-compose.documents.registry.yml` when required.                                                                                                                   |
| Your own S3-compatible CDN                  | [CDN build guide](./panda-docs/docs/cdn-build.md); preserve your bucket, prefix, region, optional endpoint, viewer URL and separate credential file. Static assets default to this application; APIs/authentication stay here when CDN is enabled. |
| Kubernetes or multiple instances            | [Kubernetes templates](./panda-docs/docs/kubernetes.md) and [cluster configuration](./panda-docs/docs/cluster.md). Kubernetes is optional.                                                                                                         |

## Support

[![Buy me a coffee](./panda-docs/static/img/buy-me-a-coffee.svg)](https://buymeacoffee.com/hiforce)

If PandaForce helps you, consider supporting Rocky's work. Contributions are voluntary and do not include an SLA, priority support, or a guaranteed response or fix deadline.

## License and acknowledgements

[MIT](./LICENSE), free for personal and commercial use, modifications and forks. Hosting, models, storage and external platforms may charge separately. Maintenance is best effort. [Third-party notices](./THIRD_PARTY_NOTICES.md).

PandaForce Free is derived from the MIT-licensed [lezi-fun/codex-webui](https://github.com/lezi-fun/codex-webui). Thank you to lezi-fun and all upstream contributors. The original copyright and MIT license are preserved in [LICENSE](./LICENSE) and [LICENSES/upstream-MIT.txt](./LICENSES/upstream-MIT.txt). PandaForce is developed independently; upstream attribution does not imply endorsement.
