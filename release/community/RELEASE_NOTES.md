# PandaForce release notes

[简体中文](./RELEASE_NOTES-zh.md) · [Complete version history and packaging guide](./panda-docs/docs/releases.md)

## Development preview

Use the development build to test changes before upgrading your production installation.

[Sign-in security and recovery](./panda-docs/docs/security.md)

Try the moving development image on a separate local port with fresh volumes. Keep production credentials and data out of this project. The default installation still uses the stable release.

### Develop

```bash
git clone --branch develop --depth 1 https://github.com/hiforce/panda-force-free.git panda-force-preview
cd panda-force-preview
export COMPOSE_PROJECT_NAME=panda-force-preview PANDA_FORCE_PORT=8900
export PANDA_FORCE_IMAGE=hiforceai/panda-force:develop
docker compose pull panda-force
docker compose up -d --no-build panda-force
```

Open [http://localhost:8900](http://localhost:8900).

## v0.2.34

When you turn on project memory for a conversation, you can now choose whether to include earlier completed turns.

This release also improves image previews, reduces duplicate history requests and keeps the selected runtime and model visible when reopening a conversation. The shared AI core is included with separate browser and server entry points.

## v0.2.33

Assistant shortcuts now appear under Bots with aligned avatars and names, even when you open Create first. The assistant page keeps its heading and list layout while loading. Keyboard navigation and retry actions remain available.

## v0.2.32

Project conversations can search shared memory across Harness runtimes, including Antigravity and Codex.

Search by topic or alias and check sources without setting up a separate CLI key. Sessions can request a scoped lookup through PandaForce when a native tool is unavailable. Independent assistants do not inherit project access. This release also improves workbench loading, session titles, mobile progress, multi-replica delivery and Antigravity permission controls.

The assistant workspace loads independently of settings and automatically retries an interrupted first download.

PandaForce fetches the assistant list while loading the page. A late response cannot reopen the page after you leave. If the second download fails, you can retry manually.

## v0.2.31

Visual skills adapt to your chosen format. Generate an image, save an editable plan, or turn a storyboard into a video.

PandaForce discovers available image tools and saves generated originals in My Works. Antigravity can use its native image tool when available. You can also choose another executor. Confirmed capacity refusals are retried automatically, up to three attempts in total.

## v0.2.30

SSH repositories reuse the local key by default without creating extra credentials. Antigravity CLI installs on demand.

Updated Codex CLI to 0.180.0, Grok Build to 1.0.116, ZCode CLI to 0.18.4 and MiniMax Code to 0.9.2. Qwen Code stays at 0.30.0. Personal Compose builds preinstall Antigravity CLI 1.6.3.

## v0.2.29

Idle conversations refresh less often. History checks pause when you leave the conversation or hide the tab, then resume when you return.

When native history is unchanged, the browser keeps the messages and pagination it already has. Managed conversations share pending requests. Session previews omit generated workspace instructions.

## v0.2.28

The new topic view loads one branch at a time. Open **Project → Memory → Topics → Organize memory** to enable automatic organization. Exact duplicates merge directly. A second model check reviews complementary facts before merging them. Conflicts and important changes stay available for review without blocking other work. Each applied batch preserves its sources and can be undone.

Panda CLI 1.8.2 supports review, approval, undo and reindexing. Start with `panda memory cleanup status --project PROJECT --json`. Session list polling now follows the visible page, and the notification center checks less often when closed.

## v0.2.27

New conversations load a compact memory.md view of key project facts. Codex can look up related topics and use the latest recorded status for follow-up questions. Administrator sessions can keep their host environment while reading project memory. Completed replies now clear the thinking indicator and show the recorded run time.

## v0.2.26

The Rocky Linux image bundles Codex 0.177.4, Grok Build 1.0.112, ZCode 0.18.0, MiniMax Code 0.8.8 and Qwen Code 0.30.0. Manage Git ports in Security Center. Project memory now retains more facts from long replies and attachment descriptions and improves recall for short identifiers.

## v0.2.25

The configured model decides which events, photos and confirmations belong in project memory. If organization fails, PandaForce retries without saving the original request as a memory. Existing memories stay in place until you review or remove them.

## v0.2.24

Review a proposed SSH command and its target in a project conversation before running it. Administrators can grant and revoke access to their own saved hosts. Each command needs confirmation.

Project memory defaults to user messages. You can opt in to cited conclusions from final AI replies. Recent and explicitly confirmed facts get a ranking boost. Updated AI findings can supersede earlier AI findings about the same property while retaining history.

## v0.2.23

Manage Git repositories from the project page. Save a repository for later, clone it immediately or pull a fast-forward update into a clean checkout. Administrators can reuse HTTPS credentials or an SSH public key and verify the Git server fingerprint. Spending controls now reserve model costs before dispatch and track usage by project and Bot.

This release adds sign-in limits, device management, passkeys, authenticator apps, one-time backup codes, sign-in notifications and administrator recovery. The security center also controls access and spending. Full-access conversations reuse the verified browser session. When verification is required, the dialog explains why and shows a support reference. Connector and storage actions now respect the capabilities of installed providers.

## v0.2.22

Protects Bot conversations when a provider reuses a native session ID. Session ownership, deletion receipts and cleanup leases now retain their binding generation across retries and restarts. Legacy cleanup whose target cannot be verified is retained for attention while new conversations remain usable.

Improves Harness health observations and context budgeting, including native window discovery, output reservations and handoff limits. Reviewed provider descriptors drive runtime presentation and creation capabilities, and media API adapters use a protocol registry with bounded, abort-aware response handling. Build and release tooling receives stricter type coverage.

[Install](./panda-docs/docs/installation.md) · [Details](./panda-docs/docs/releases.md#0222)

## v0.2.21

Fixes current authorization for native project memory, MySQL cross-domain reads with small connection pools, and recovery of version-bound media executor jobs. OAuth and Drive cancellation now cover deferred dispatch, stalled responses and downloads without interrupting other callers sharing a token refresh.

Executor recovery distinguishes an unavailable protocol version from revoked credentials and preserves the original task ID. Returning from an older writer can conservatively stop historical jobs rather than restore an interrupted authorization history. No application database schema migration or base image refresh is required.
[Install](./panda-docs/docs/installation.md) · [Details](./panda-docs/docs/releases.md#0221)

## v0.2.20

Adds a verified Miniforge3 / Conda 26.9.4 layer to the default Rocky Linux 9 base pair, renews active Harness turn deadlines on native activity, and centralizes runtime provider registration.
[Conda environments](./panda-docs/docs/base-images.md#conda-environments) · [Install](./panda-docs/docs/installation.md) · [Details](./panda-docs/docs/releases.md#0220)

## v0.2.19

Fixes the working directory for new sessions started from the global Sessions list and recovers stale draft directories without altering existing conversations or managed projects.
[Install](./panda-docs/docs/installation.md) · [Details](./panda-docs/docs/releases.md#0219)

## v0.2.18

Adds native in-turn Qwen Code steering through the shared Harness interface with safer delivery receipts.
[Qwen steering](./panda-docs/docs/harness-runtimes.md#qwen-mid-turn-steering) · [Install](./panda-docs/docs/installation.md) · [Details](./panda-docs/docs/releases.md#0218)

## v0.2.17

Restores measured session token usage for local Qwen Code models and adds a local-model usage FAQ.
[Qwen usage FAQ](./panda-docs/docs/harness-runtimes.md#qwen-local-model-usage-faq) · [Install](./panda-docs/docs/installation.md) · [Details](./panda-docs/docs/releases.md#0217)

## v0.2.16

Enables supported local Qwen Code runtimes for creation, adds per-instance creation capability settings, and fixes creation delivery retries.
[Creation capabilities](./panda-docs/docs/harness-runtimes.md#configure-creation-capabilities) · [Install](./panda-docs/docs/installation.md) · [Details](./panda-docs/docs/releases.md#0216)

## v0.2.14

Redesigns Harness Runtime instance management, adds independent model and Git connectors, and improves desktop and mobile runtime settings.
[Harness Runtimes](./panda-docs/docs/harness-runtimes.md) · [Install](./panda-docs/docs/installation.md) · [Details](./panda-docs/docs/releases.md#0214)

## v0.2.13

Adds Qwen Code CLI 0.29.6 with native ACP, visible reasoning, image input and shared permission settings.
[Details](./panda-docs/docs/releases.md#0213)

## v0.2.12

Bundles MiniMax Code CLI 0.8.2 and fixes M4 reasoning configuration in conversations.
[MiniMax Code](./panda-docs/docs/harness-runtimes.md#minimax-code) · [Details](./panda-docs/docs/releases.md#0212)

## v0.2.11

Includes updated Panda CLI commands for projects, documents, skills, creations, assistants, sessions and publishing. New creations default to documents; mobile displays a dedicated media executor icon and disables sending until a required executor is ready.
[Install](./panda-docs/docs/installation.md) · [CLI guide](./panda-docs/docs/panda-cli.md) · [Details](./panda-docs/docs/releases.md#0211)

## v0.2.7

Adds mid-turn follow-up messages for Codex, resumes eligible project chats on shared Codex connections, and introduces geographic filters/grouping in the project memory atlas, memory recall before web lookup, configurable creation executors and browsable storage connections.
[Install](./panda-docs/docs/installation.md) · [Harness setup](./panda-docs/docs/harness-runtimes.md) · [Details](./panda-docs/docs/releases.md#027)

## v0.1.4

Adds the ZCode conversation runtime, a notification center, a standalone SSH terminal, and improved multi-turn creation conversations.
[Install](./panda-docs/docs/installation.md) · [Harness setup](./panda-docs/docs/harness-runtimes.md) · [Details](./panda-docs/docs/releases.md#014)
