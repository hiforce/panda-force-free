---
title: Package and publish manually
---

Maintainers build a tested source export and push versioned images to the selected registry. End users should pull a published image; local builds are a separate source-development path. The current public release is `hiforceai/panda-force:0.2.34` for Linux amd64. Application builds reuse the matched, digest-pinned public Rocky creative build/runtime bases. Verify a release digest after pushing and test a pristine container before announcing it.

```bash
PANDA_FORCE_IMAGE=hiforceai/panda-force:VERSION
export PANDA_FORCE_IMAGE
docker build -t "$PANDA_FORCE_IMAGE" .
docker push "$PANDA_FORCE_IMAGE"
```

Replace the example with your actual authenticated registry and reviewed version. Authenticate using your own registry tooling. Keep credentials outside source and build context. This command is a manual example, not evidence of a published image.

Users can set `PANDA_FORCE_IMAGE` to that exact tag and run:

```bash
docker compose pull panda-force
docker compose up -d --no-build
docker compose logs panda-force
```

Review source, dependency licenses, English comments and the explicit public inventory before exporting. Verify the final clean tree, then review staged files. No internal Git history, old help, design records or agent directories belong in the public snapshot. Release changes go to the private repository for review first.

## Maintainer source snapshots

Keep the previous clean export and its `SNAPSHOT.json` outside the working checkout. Its file hashes identify that baseline; public Git records later community edits.

For a new version or selected patch, test the reviewed result in the private development repository. Update the approved public file list only after checking ownership and license eligibility. Export the committed tree, then generate a full-index patch between the old and new clean exports.

```bash
bun scripts/release/prepare-update.mjs \
  --base /absolute/path/to/previous-export \
  --next /absolute/path/to/new-export \
  --out /absolute/path/to/update.patch \
  --repo /absolute/path/to/public-checkout --apply
```

Three-way application preserves independent public changes and stops on conflicts. The tool neither commits nor pushes. Do not merge private Git branches into the public repository. New commercial material in an existing filename still needs explicit review; a path whitelist cannot make that licensing decision.

## 0.2.34

Use Git tag `v0.2.34` and image `hiforceai/panda-force:0.2.34` on Linux amd64. When enabling project memory for a conversation, choose whether to include completed turns from its history.

## 0.2.33

Use Git tag `v0.2.33` and image `hiforceai/panda-force:0.2.33` on Linux amd64. Assistant shortcuts now keep their avatar and navigation styles on every page.

## 0.2.32

Use Git tag `v0.2.32` and image `hiforceai/panda-force:0.2.32` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

Project conversations can search shared memory across Harness runtimes, including Antigravity and Codex. Search by topic or alias and check sources without setting up a separate CLI key. Sessions can request a scoped lookup through PandaForce when a native tool is unavailable. Independent assistants do not inherit project access. This release also improves workbench loading, session titles, mobile progress, multi-replica delivery and Antigravity permission controls.

The assistant workspace loads independently of settings and automatically retries an interrupted first download.

## 0.2.31

Use Git tag `v0.2.31` and image `hiforceai/panda-force:0.2.31` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

Visual skills adapt to your chosen format. Generate an image, save an editable plan, or turn a storyboard into a video.

## 0.2.30

Use Git tag `v0.2.30` and image `hiforceai/panda-force:0.2.30` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

SSH repositories reuse the local key by default without creating extra credentials. Antigravity CLI installs on demand.

## 0.2.29

Use Git tag `v0.2.29` and image `hiforceai/panda-force:0.2.29` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

Idle conversations refresh less often. History checks pause when you leave the conversation or hide the tab, then resume when you return.

## 0.2.28

Use Git tag `v0.2.28` and image `hiforceai/panda-force:0.2.28` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

Project memory supports topic browsing, automatic organization and batch undo.

## 0.2.27

Use Git tag `v0.2.27` and image `hiforceai/panda-force:0.2.27` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

New conversations load a compact memory.md view of key project facts. Codex can look up related topics and use the latest recorded status for follow-up questions. Administrator sessions can keep their host environment while reading project memory. Completed replies now clear the thinking indicator and show the recorded run time.

## 0.2.26

Use Git tag `v0.2.26` and image `hiforceai/panda-force:0.2.26` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

The Rocky Linux image bundles Codex 0.177.4, Grok Build 1.0.112, ZCode 0.18.0, MiniMax Code 0.8.8 and Qwen Code 0.30.0. Manage Git ports in Security Center. Project memory now retains more facts from long replies and attachment descriptions and improves recall for short identifiers.

## 0.2.25

Use Git tag `v0.2.25` and image `hiforceai/panda-force:0.2.25` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

The configured model decides which events, photos and confirmations belong in project memory. If organization fails, PandaForce retries without saving the original request as a memory. Existing memories stay in place until you review or remove them.

## 0.2.24

Use Git tag `v0.2.24` and image `hiforceai/panda-force:0.2.24` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

Review a proposed SSH command and its target in a project conversation before running it. Administrators can grant and revoke access to their own saved hosts. Each command needs confirmation.

Project memory defaults to user messages. You can opt in to cited conclusions from final AI replies. Recent and explicitly confirmed facts get a ranking boost. Updated AI findings can supersede earlier AI findings about the same property while retaining history.

## 0.2.23

Use Git tag `v0.2.23` and image `hiforceai/panda-force:0.2.23` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

Manage Git repositories from the project page. Save a repository for later, clone it immediately or pull a fast-forward update into a clean checkout. Administrators can reuse HTTPS credentials or an SSH public key and verify the Git server fingerprint. Spending controls now reserve model costs before dispatch and track usage by project and Bot.

This release also adds sign-in protection, device revocation and administrator recovery. Review the [security guide](security.md) before upgrading.

## 0.2.22

Use Git tag `v0.2.22` and image `hiforceai/panda-force:0.2.22` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Keep Bot session ownership and deletion receipts bound to the original generation across restarts. When an old cleanup target cannot be verified, retain it for attention and preserve the active replacement conversation.
- Resolve implicit runtime selection consistently across execution, continuation and cleanup. Restore legacy sessions through trusted ownership records and keep the actual runtime attached to Bot work.
- Expire runtime health observations, fence late observations and budget prompts against native context occupancy, model windows, multimodal inputs and effective output limits.
- Register reviewed Harness descriptors and media API protocols through shared contracts. Bound response bodies, merge request headers consistently and cancel stalled or late responses.
- Retain the existing digest-pinned Rocky Linux 9 and Conda bases. Build packaging runs separately from regression verification.

## 0.2.21

Use Git tag `v0.2.21` and image `hiforceai/panda-force:0.2.21` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Check current contribute permission before native memory is enabled, staged, committed or queued. Revocation clears pending text; audit events omit conversation bodies and credentials.
- Reuse the active MySQL transaction connection for trusted cross-domain authorization and ownership reads, keeping each domain's write transaction ownership. This prevents connection starvation with small pools.
- Recover media jobs using the exact retained protocol version and original provider task ID. Missing versions remain recoverable; revoked or rotated credentials cannot reactivate old bindings. Normal key rotation still allows new jobs.
- Preserve cancellation before actual OAuth dispatch; bound JSON response bytes and fragments and clean up stalled or late responses. Drive downloads carry both client cancellation and the internal deadline through response streaming. Concurrent token refreshes share ownership without one subscriber cancelling others.
- Rollback boundary: a current-format job passing through an older configuration writer may stop conservatively after upgrade. Pure legacy records without a trusted authorization epoch use a bounded history check; recovery is never permission to resubmit an uncertain paid request.
- Include the verified architecture boundary and responsibility refactors required by these fixes, and omit empty skill-context markers from ordinary conversation messages.
- No application database schema migration. The existing pinned Rocky Linux 9 / Conda build and runtime bases are unchanged.

## 0.2.20

Use Git tag `v0.2.20` and image `hiforceai/panda-force:0.2.20` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Include the matched Rocky Linux 9 build/runtime base pair with checksum-pinned Miniforge3 26.9.4-2 (Conda 26.9.4). The default creative Python and Harness CLI versions are unchanged.
- Renew ordinary Harness turn deadlines on meaningful native activity instead of cutting an active turn off at a fixed elapsed limit. A silent turn uses the shared 30-minute inactivity deadline and is not automatically replayed.
- Register the seven reviewed native Harness providers through the shared provider registry. Keep operator profiles, account isolation, and application policy boundaries unchanged.
- Conda is opt-in: create environments in an authorized persistent project workspace. Automated environment management or environment selection UI is not included in this release.
- No application database schema change.

Documentation and CI follow-up on `main` and `develop`: [portable self-hosted CI builds](base-images.md#use-the-published-base-pair-in-your-own-ci) and standalone `RELEASE_NOTES.md` / `RELEASE_NOTES-zh.md`. The original release tag and application image are unchanged.

## 0.2.19

Use Git tag `v0.2.19` and image `hiforceai/panda-force:0.2.19` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- New sessions from the global Sessions list start unassigned in the configured default working directory or configured projectless mode, rather than inheriting the previous conversation.
- Recover a new unassigned draft when its stored directory is no longer valid. Existing conversations and explicit managed-project destinations are not relocated, and transient failures do not trigger fallback.
- Preserve the shared native and Harness session workspace selection, existing database schema, credentials, and pinned Rocky Linux 9 bases.

## 0.2.18

Use Git tag `v0.2.18` and image `hiforceai/panda-force:0.2.18` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Enable native mid-turn text steering for verified Qwen Code 0.29.6 ordinary conversations. Supplements use the active ACP turn, not a second prompt.
- Wait for the runtime's safe drain boundary during observed tools or permission requests. Commit one steering receipt after the native reply is written; do not automatically replay uncertain deliveries.
- Separate shared ACP steering strategies, provider-specific compatibility and model discovery, and scoped application tool readiness behind the common Harness contract.
- Verify native Qwen text steering, tool approval, scoped creation, measured usage, and desktop/mobile conversation recovery. Keep the existing pinned Rocky Linux 9 bases and database schema.

## 0.2.17

Use Git tag `v0.2.17` and image `hiforceai/panda-force:0.2.17` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Capture measured token usage from Qwen Code 0.29.6 ACP streaming notifications, including input, output, cached and reasoning counters when available.
- Sum measured provider requests within a turn, exclude transcript replay and context occupancy, and prefer the terminal total when provided without double-counting.
- Preserve usage across conversation reloads. No telemetry opt-in or additional PandaForce switch is required; the OpenAI-compatible server and gateway must return real usage counters.
- Add a bilingual README FAQ and detailed [local model usage guide](harness-runtimes.md#qwen-local-model-usage-faq).
- Keep the existing pinned Rocky Linux 9 bases and database schema.

## 0.2.16

Use Git tag `v0.2.16` and image `hiforceai/panda-force:0.2.16` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Enable scoped document, presentation and web creation for supported local Qwen Code 0.29.6 and compatible local model-connector runtimes through per-instance opt-in and image-understanding settings.
- Keep unsupported native rendering capabilities disabled and preserve the existing scoped tool, lease, context and project authorization boundaries.
- Accept optional bounded explanatory text in creation delivery calls; return structured correction guidance for invalid choices and stop after four failed attempts to authorize delivery rather than continuing inference indefinitely.
- Start a blank composer from the primary Creation navigation while preserving drafts on history navigation or uncertain submissions.
- Preserve the existing digest-pinned Rocky Linux 9 creative and Harness bases. No database schema migration is required.

## 0.2.15

Use Git tag `v0.2.15` and image `hiforceai/panda-force:0.2.15` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Repair ordinary Harness conversations that reference generated deliverables by filename: supported images, documents, slides, audio and video now receive appropriate previews or authenticated original-file downloads.
- Display owned uploaded images in chat and preserve original filenames on download.
- Reconcile completed turn status with committed run receipts and clear temporary read-error notices after recovery.
- Add bounded, paged slide previews and constrain isolated Office conversion concurrency for complex decks.
- Retains the existing immutable Rocky Linux 9 creative and Harness bases. No application database schema upgrade is required by these fixes.

## 0.2.14

Use Git tag `v0.2.14` and image `hiforceai/panda-force:0.2.14` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Redesigned Harness Runtime settings: connection source, model, status, default instance, compact desktop/mobile actions, and grouped add/edit forms.
- Register independent runtimes using approved host, application-process or remote profiles; manage their default model, reasoning and availability, and test a connection or a small model message.
- Add reviewed Git repository and model provider connectors, with explicit endpoint allowlists, encrypted credentials and observed SSH host-key confirmation.
- Bind Codex Responses and Qwen Chat Completions runtimes to compatible independent model provider connectors; add Git repositories to project workspaces without overwriting existing changes.
- Discover reviewed built-in system plugin definitions for Harness, executor, connector and storage types. Restore the saved application route when leaving Settings.
- Retains the matching public Rocky Linux 9 base images and bundled Qwen Code 0.29.6, MiniMax Code 0.8.2, Codex, Grok Build and ZCode.


## 0.2.13

Use Git tag `v0.2.13` and image `hiforceai/panda-force:0.2.13` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Bundles Qwen Code CLI 0.29.6 in the matching Rocky Linux 9 build and runtime bases.
- Adds native ACP conversation profiles for text, image-compatible models, provider-reported reasoning and session resume.
- Streams visible reasoning into the shared conversation activity display, including expandable completed activity.
- Adds the shared confirmed Full access permission option when Qwen advertises its native mode; manual approval remains the default.
- Preserves operator-owned provider credentials and model settings. Qwen is a conversation runtime in this release, not a media executor or Bot runtime.


## 0.2.12

Use Git tag `v0.2.12` and image `hiforceai/panda-force:0.2.12` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Adds the MiniMax Code ACP Harness Runtime and bundles the pinned CLI, tools and native SQLite binding in the image.
- Preserves the selected M4 entry while using the compatible native thinking variant for prompts. The model default and five explicit reasoning levels are available.
- Provides an opt-in Compose overlay and [account setup for mainland China and international users](harness-runtimes.md#minimax-code).

## 0.2.11

Use Git tag `v0.2.11` and image `hiforceai/panda-force:0.2.11` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- New creations default to documents. Choose a specific output type in the composer.
- The mobile toolbar shows a dedicated executor icon and blocks sending when the selected output needs an executor.
- Includes Panda CLI 1.7.2 and uses the existing pinned build and runtime bases.

## 0.2.10

Consolidates shared HTTP and UI code, protects Harness and project memory boundaries, corrects Bot lease handling, keeps document saves available when message acknowledgements are delayed or fail, and protects CLI session detachment with active evidence. Includes Panda CLI 1.7.2.

## 0.2.9

PandaForce includes Panda CLI 1.7.0 with 157 public commands. Use it for project and document workflows, assistant tasks, skills, creations, sessions, and reviewed builds and publishing. The CLI preserves the existing HTTP protocol and command contracts. Read the [Panda CLI guide](panda-cli.md) for installation, access keys, CI, recovery and the command reference.

Use Git tag `v0.2.9` and image `hiforceai/panda-force:0.2.9` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

## 0.2.7

Use Git tag `v0.2.7` and image `hiforceai/panda-force:0.2.7` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Resume eligible project conversations on the configured shared Codex connection and keep the existing conversation history, workspace, and permission settings. This applies to non-private Codex project conversations with memory write and recall disabled and no retained memory references.
- Send a follow-up into the active Codex turn. Refreshing shows the follow-up once. Project conversations display reasoning summaries, interim messages, and command activity in the standard timeline.
- Send a follow-up while Claude Code is working when the configured ACP adapter supports active-turn delivery.
- Switch an existing Codex project conversation to Grok Build while keeping its project, working directory, and unsent draft. Model discovery runs separately so a slow catalog does not block the engine change.

## 0.2.6

Use Git tag `v0.2.6` and image `hiforceai/panda-force:0.2.6` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Open older Codex CLI conversations in the browser and page through earlier messages.
- Recover saved messages when a Codex conversation's local pagination index is empty.
- Keep chat bubbles and copied text clear of internal context. Live updates and history reloads show each send once.

## 0.2.5

Use Git tag `v0.2.5` and image `hiforceai/panda-force:0.2.5` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Filter and group the project memory atlas by location, and combine location with topic, type or time.
- Use source-backed venue, street and city relationships to find related project memories.
- Give the conversation runtime relevant project memory before it uses the web to fill in public details.

## 0.2.4

The `develop` branch uses the Linux amd64 image `hiforceai/panda-force:0.2.4`. [Install](installation.md) or [upgrade](updates.md).

- Configure API and CLI creation executors for image, audio, video and text. Manage supported provider credentials separately and reuse them across executors.
- Register storage connections independently, assign new originals to a saved destination, and browse and download files from a dedicated tab. On mobile, storage actions use compact icon buttons.
- Open Executors, Remote and Storage from the sidebar. The Settings shortcut, account menu and browser encryption-key page have also been updated.
- This image reuses the 0.2.3 public build and runtime bases.

## 0.2.3

Use Git tag `v0.2.3` and image `hiforceai/panda-force:0.2.3` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Create raster images with Grok Build’s native Imagine tool using the selected, eligible Grok account. Open the saved work and download its original.
- Image rendering follows the selected Harness. A configured ZCode profile can use its official image plugin.
- Continue an image creation after a failed attempt while retaining the task's requirements.
- This release reuses the 0.2.2 base images and database schema.

## 0.2.2

Use Git tag `v0.2.2` and image `hiforceai/panda-force:0.2.2` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Keep public repository addresses in project memories when users describe their open-source projects. Other links no longer cause the accompanying text to be skipped in full.
- Personal follow-up questions such as “Anything else?” refresh relevant project memories. Private conversations can read permitted updates from other conversations while keeping their own messages out of project memory.
- This patch reuses the 0.2.1 base images and database schema.

## 0.2.1

Use Git tag `v0.2.1` and image `hiforceai/panda-force:0.2.1` on Linux amd64. [Install](installation.md), [upgrade](updates.md) or [build from source](building.md).

- Project memory can retain and recall authorized information across project conversations. Private conversations can use existing project memories when recall is enabled. Their messages do not become memory sources.
- Managed conversations keep a single history when switching Harness runtimes. Each supported runtime can resume its own saved session.
- Project creation categories use a common navigation layout. The mobile layout gives document and media content the full width.

- The application creates its schema on first setup and applies registered upgrades at startup. Back up the database and application state before upgrading.

## 0.1.11

Use Git tag `v0.1.11` and `hiforceai/panda-force:0.1.11` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Enabled Harness runtimes are available to Bots by default. In Settings → Harness Runtimes, turn off Bot access for an individual runtime to keep it out of the Bot picker.
- Bot chat resolves the runtime and model from the same catalog used by Bot settings. If the selection becomes unavailable, the message stays in the composer so you can choose another runtime and retry.
- Configured ZCode, Claude Code and Antigravity runtimes can handle Bot chat and tasks. Use the [Harness setup guide](harness-runtimes.md) for the required CLI and account connection.
- Creation skills use full-width covers with a compact add button next to the title.
- The creations library has category lists and thumbnail cards for images, slides and videos, with an in-page viewer for saved PowerPoint files.
- Creation uses the selected runtime to save native outputs. You can send additional instructions while a creation is active, and the composer clears skills that were already submitted.

## 0.1.8

Use Git tag `v0.1.8` and `hiforceai/panda-force:0.1.8` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Assistant management fits the title, task counts, search and actions into one row on wide screens. Search stays next to the actions on mobile.
- The project directory brings creation, search and view controls into a compact toolbar and wraps the secondary controls on narrow screens.
- Skills use a compact toolbar and the shared loading indicator when opening the page or fetching the catalog. Retry keeps your query.

## 0.1.7

Use Git tag `v0.1.7` and `hiforceai/panda-force:0.1.7` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- The session workspace shows the project, model, status and last activity in compact rows. The main list and project session lists show 30 rows per page. Search can find older conversations.
- The sidebar groups conversations by working folder. Each expanded folder shows its subfolders first, followed by the conversations stored directly in that folder.
- Administrators can set additional folder-tree roots. Restricted installations start the tree at their configured working folder. See [session folder roots](configuration.md#session-folder-roots).

## 0.1.6

Use Git tag `v0.1.6` and `hiforceai/panda-force:0.1.6` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- The creation home uses a compact composer and larger skill covers. Select a cover or title to read the full description. Open creation history from the header to search and return to earlier work.
- Switching between creation and conversations refreshes the engine controls and transcript for the destination and preserves unsent drafts.
- The optional Antigravity ACP runtime offers automatic tool approval for the next turn. New sessions ask for approval by default. See the [Antigravity setup](harness-runtimes.md#antigravity-cli).

## 0.1.10

Use Git tag `v0.1.10` and `hiforceai/panda-force:0.1.10` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Open and confirm Full access from the settings of a new Claude Code conversation. Canceling keeps the current permission, and the confirmed permission takes effect on the next message.
- Discover models and send test messages through a host runtime using the configured shared workspace.
- Update the optional Claude Code build recipe to CLI 2.1.332 with Claude Agent ACP 0.110.1. The public application image uses the operator-supplied Claude installation. [Set up Claude Code](harness-runtimes.md).

## 0.1.5

Use Git tag `v0.1.5` and `hiforceai/panda-force:0.1.5` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Save a runtime model in a project conversation before the first message. The first turn uses the chosen model and the composer retains the draft when settings are saved.
- Keep follow-up drafts while managed conversation runtimes are responding. Send after the turn ends or stop the turn explicitly.
- Refine the standalone SSH terminal header on small screens.
- Document [named Harness Runtimes](harness-runtimes.md), including the optional Antigravity ACP adapter and its operator-built image.

## 0.1.4

Use Git tag `v0.1.4` and `hiforceai/panda-force:0.1.4` on Linux amd64. [Install](installation.md) or [upgrade](updates.md).

- Adds the experimental ZCode conversation runtime with named profiles, streamed replies, thinking and tool activity, usage where reported, and native approvals.
- Keeps creative discussions in the same session. Questions and missing requirements can be resolved before generating another artifact.
- Adds a compact notification center with paginated history and shared notification sources.
- Adds workspace tool links and a standalone SSH terminal with password and key authentication, host fingerprint review, reconnect and font controls.
- The Rocky Linux 9 build and runtime bases now ship ZCode CLI 0.17.1 from ZCode 3.18.2, alongside Codex CLI and Grok Build. Configure your own provider to enable it.

## 0.1.3

The `v0.1.3` Git tag and `hiforceai/panda-force:0.1.3` application image identify this patch release. [Install](installation.md) or [upgrade with Compose](updates.md).

- Show a shared sending indicator inside the send button in creation, conversations and Bot chat.
- Resolve the Harness selection before the first creation request. Keep the draft and reuse the original request ID when a response is lost.
- Show model and reasoning settings in creation. The service manages execution permissions for creation tasks.

## 0.1.2

The immutable `v0.1.2` tag and `hiforceai/panda-force:0.1.2` application image identify this release. Branches may receive later documentation or development updates; use the version tag for the exact release source. Both Codex CLI and Grok Build are included; the optional Compose account service provides native Grok credential renewal. [Install and select Harness Runtimes](harness-runtimes.md).

- Keep active creation runs alive through activity-based budgets, while retaining inactivity, cancellation, disconnect and user-question handling.
- Persist completion notifications atomically with saved artifacts; the inbox opens the authorized document or exact asset version and retains read state.
- Add maintained Rocky Linux creative build/runtime recipes, dependency profiles and locks for slides, images, research, writing, web and video. Document the [contents, purpose and self-build workflow](base-images.md); the matching public Rocky pair is now the default.
- Renew Grok credentials through an account-owned broker and preserve portable account directories and socket mounts across runtime sessions.
- Compact project context in the session inspector and remove the Files/Changes/Terminal shortcut block from its overview.
- Align README, installation/upgrade instructions, Compose application/account helpers and all Kubernetes application/init roles at 0.1.2; verify a clean install and upgrade without replacing account/data volumes.
- Align the application and community source version at 0.1.2. The project uses `bun.lock`; no root `package-lock.json` is generated.

## 0.1.1

- Add the shared camera, photo, file, installed-skill and project-document picker to Bot conversations. Project documents attach a copy of the selected saved version under the existing read permissions.
- Keep generated documents in the Bot conversation with preview, Markdown source, copy and download controls; they are not automatically archived to projects. Place the short delivery caption beneath the skill title using the shared row style.
- Preserve Bot input drafts across navigation and uncertain send receipts. Bind selected materials and skill guidance to the owner, conversation generation and execution lease; older text-only conversations receive the material toolset safely.
- Decode URI-encoded Chinese image paths through the existing local-file authorization checks. Local image previews offer an explicit original-image download that preserves the filename and bytes.
- Retain the existing digest-pinned dependency bases and complete self-build instructions. Docker/Compose and Kubernetes installation examples now select 0.1.1. Unchanged installation, database and base-build behavior reuses the completed 0.1.0 verification baseline.

## 0.1.0

- Bring the document workspace, projects, creation tasks, skills, Bot workspaces and shared UI from the reviewed develop source into the stable release.
- Unify material, skill and project-document selection, model/permission settings, panel typography and mobile viewport boundaries.
- Preserve draft ownership and workbench layout through menu navigation and browser history; ignore hidden input focus and superseded session reads.
- Offer SQLite or MySQL after first administrator creation. MySQL activation includes account identity, password hashes and application settings, with verified migration and restart recovery.
- Reuse the existing public dependency bases by default, and document complete local base-build and private-registry override commands.
- Package with compilation/startup checks while recording separately completed source and affected behavior verification; no fresh full-product regression is implied.

## 0.0.21

- Keep viewed image previews stable while conversation activity and history update.
- Preserve the decoded preview when reconnecting or refreshing the same session history.
- Continue loading thumbnails in the conversation and original image bytes when opening the viewer.
- Keep reserved attachment workspace instructions out of session previews and cached sidebar titles.

## 0.0.20

Composer uploads now use the selected working directory. File processing and generated deliverables use separate per-session directories under that workspace, with a stable marker to detect mismatched engine and web-service mounts. Existing attachment links and OSS storage remain compatible. This behavior is automatic; shared engines retain the existing requirement to mount workspaces at the same absolute path.

Source builds can optionally upload compiled static resources to an S3-compatible store and load them through an HTTPS CDN. Resources use content hashes, year/month paths and cross-build reuse. Storage credentials are supplied only during builds. The published default image uses local application resources and requires no CDN credentials. See [CDN configuration](cdn-build.md).

## 0.0.19

- Apply the red-flame panda identity to navigation, authentication, browser icons and the README banner.
- Refresh opaque Apple Home Screen icons, light/dark launch images and startup progress colors.
- Brand-only releases can select `VERIFICATION_PROFILE=brand`; build records identify the targeted checks and skipped suites.

## 0.0.18

- Conversation titles refresh when the engine updates a session preview through polling, including engines that do not emit a name notification.
- Native `threadName` notifications and older name notifications update the active heading and sidebar without reloading.
- Starting a session from a project page automatically selects that project and uses its managed directory, including the global New session button and the empty-project action.
- Project selection remains editable before sending. New-session navigation clears the previous active session before rendering its project controls.

## 0.0.17

- New conversations activate their session route before the inspector refreshes, so live usage appears without reloading.
- Configured provider models remain selectable, including custom catalogs.
- The model-provider guide covers Codex CLI setup for 智谱 GLM, Ollama and DeepSeek, with container configuration and troubleshooting.

## 0.0.16

- Paused goals appear when opening or reconnecting to a session, with explicit Resume goal controls in the status area and goal details.
- Resuming keeps the same goal, objective, budget and unsent message. Failed requests can be retried, and delayed responses cannot overwrite another session.
- Native goal changes outside a running turn are accepted at the engine adapter boundary; newer notifications take precedence over an older status read.
- The required browser checks cover desktop Chromium and mobile WebKit.

## 0.0.15

- Home Screen installation includes dedicated opaque PandaForce icons, light/dark iPhone launch images, a standalone web app manifest and immediate startup feedback before JavaScript, localization and authentication finish. Authentication and language loading run concurrently.

- New projects own persistent folders named by their code. New project sessions use the server-bound folder; linking historical sessions preserves their original directories.
- Configure `PANDA_FORCE_PROJECTS_ROOT` for Docker, Compose or Kubernetes. Shared host engines need the same absolute persistent path in both environments.
- `PANDA_FORCE_ALLOW_EXTERNAL_DIRECTORIES` defaults to `true`. Setting `false` limits web directory and session browsing, filters external history and notifications, and isolates browser caches. This visibility setting is separate from engine permissions.
- Project creation is retryable without creating duplicates. Existing unknown folders and symbolic links are preserved; bound project codes remain fixed while names and descriptions stay editable.
- File mention search remains available before the first project folder is created.
- Working-folder controls use the available row width on phones instead of truncating short names. Loaded conversation images retain their decoded nodes across live updates and history resynchronization.

## 0.0.3

Host-connected sessions now preserve asynchronous question tools as interactive cards. Choose an option or enter a custom answer, select **Add answer to message**, then send the message. Answer preparation preserves existing drafts; later replies collapse previous questionnaires into history.

## 0.0.4

Question cards now send answers directly when you select **Submit answer**. Selecting an option alone does not send anything. Existing composer drafts and attachments stay untouched. Failed submissions can be retried; unconfirmed delivery is shown separately to avoid duplicate sends.

Shared sessions now subscribe to live events and approval requests even when history uses native pagination. Metadata-only rejoin is limited to already loaded threads, preserving their permissions and avoiding a full-history response.

## 0.0.5

Approval actions appear together in one row: allow once, allow similar commands (or this conversation when supported), then deny. Buttons share their available width and touch-target height. Deny uses danger styling in Light and Dark themes.

Session status now follows native activity and the newest turn, including a turn with no visible items yet. Older completion events cannot mark a newer task complete. Status-only history updates refresh both the conversation and sidebar, and live thread status updates invalidate cached activity metadata.

## 0.0.6

- Rejected HTTP and WebSocket requests keep the normal PandaForce sign-in flow without triggering the browser's native Basic authentication dialog. Existing valid sessions remain usable after reconnecting.

The frontend is organized into bounded feature modules with explicit service interfaces. Domain state has scoped read and write capabilities, and view updates use a closed projection channel. Conversation state stays independent of its rendered DOM.

Folder browsing preserves the latest request and typed path. Session renames update the conversation and sidebar together. Explicit project visibility persists independently of working folders. Dark-theme denial actions have clearer contrast, and the composer fits the keyboard viewport in mobile landscape mode.

Maintainers can run `bun run verify` for build checks, unit and integration tests, and the isolated browser suite. Results include per-suite logs, timeouts, and explicit exclusions for live-service diagnostics.

Sending remains reliable when background updates arrive during a pointer press, and hovered send controls keep readable colors. Answered asynchronous questions restore as collapsed history after a refresh or session switch.

## 0.0.7

The interface now uses shared language negotiation and message catalogs across
sign-in pages and the workspace. Choose English or Simplified Chinese in
**Settings → Appearance → Language**. Unset preferences follow the order of your
browser languages, with English as the final fallback. Language packs load on
demand, and supported languages are validated for matching keys and ICU parameters.

Changing language preserves composer drafts, focus, text selection, attachments,
and pending question choices. Native CLI responses, visible reasoning summaries,
commands, logs, diagnostics, question text, options, filenames, and project names
keep their original text.

PandaForce confirmation dialogs now handle session deletion and model-account
sign-out. Notification permission is requested only after an explicit action.
Approvals and questionnaires retain their existing single-submission behavior.

Maintainers can validate message IDs, required arguments, catalogs, generated
indexes, and parameter types with `bun run check:i18n`. The release retains the
shared verification entry point and adds coverage for language negotiation,
plugin resource isolation, native-content preservation, and Git-status tooltips.

## 0.0.8

Mobile navigation keeps labels readable. Permissions and model settings use compact
icon buttons with popovers beside the queue and send controls; desktop keeps the
full dropdowns. The composer remains accessible with the software keyboard open.

Pending asynchronous questionnaires remain interactive when older messages are
loaded or reconciled. Touch selection and **Submit answer** work directly without
sending the composer draft. Command approvals retain separate allow-once, scoped
allow, and danger-styled deny actions; choosing an answer does not grant execution
permission.

Existing-session preparation and input share one browser request, removing an
extra browser round trip. Loaded sessions avoid an unnecessary full resume.
Conversation history continues to use native pagination and bounded questionnaire
supplementation. An uncertain send acknowledgment is never automatically replayed.

Unassigned conversations show the ten most recent sessions and support folder
browsing. Project session association supports search and folder filtering.

Maintainer checks now enforce TypeScript contracts, dependency boundaries, scoped
state access, linting, formatting and sanitized message rendering. The image build
runs the complete verification plan and records its source identity in
`/app/verification.json`. Development tools remain outside the runtime image.

The conversation-engine boundary separates native events, capabilities and approval
decisions from application code. Codex remains the registered engine; this release
does not add a Claude or Spark CLI adapter. An [optional gateway cluster](./cluster.md)
adds authenticated owner routing, event replay and durable command identities.
Default single-instance installations continue to use SQLite without PostgreSQL.

## 0.0.9

The session workspace now keeps usage, execution status, project context, model and
permission settings, and tools in a dedicated side panel. The conversation and
composer share one centered reading column as panels open or close. On phones,
compact controls and bottom sheets leave more room for the conversation.

Model, permission, usage and tool dialogs are centered on desktop, with visible
headers and action bars when their content scrolls. Session usage is restored from
native history after opening or refreshing a conversation, then updated by live
reports. Missing values remain explicitly unavailable.

The sidebar uses consistent typography and distinct connection and settings icons.
**Recent** shows the latest ten unassigned sessions; **Folders** expands working
folders in place, with readable paths, counts and keyboard navigation. Background
list updates preserve an open session menu and its focus.

Workspace preparation now displays the bundled Panda logo and a themed brand
banner above the real loading steps. The logo loads before sign-in and supports
small screens, Light and Dark themes. The build verifies all 76 required steps,
including 68 isolated browser suites.

## 0.0.10

Global language, appearance, reading width, focus mode and browser full screen now
live in the top navigation. Session titles stay with the conversation. Comfortable,
Wide and Fill layouts align the title, messages and composer between the side panels;
phones use compact preference buttons and bottom sheets.

Light, Graphite, Silk and Aurora appearances share the same preference with Settings.
Changing appearance, language or layout preserves drafts and focus. Language follows
the browser until explicitly selected, with English as fallback; native engine output
keeps its original wording.

Mobile home height recovers after keyboard, page activation and orientation changes.
Upgraded pages replace incomplete shared translation catalogs, use a versioned locale
module and retain live translation bindings, preventing raw translation keys in menus.

Submitting a new message returns to the latest conversation content. Delayed image,
font and layout growth continues to follow the bottom; scrolling up to read history
pauses that behavior. Answered questionnaires are reconciled with native history so
completed questions do not remain as pending requests.

The image build runs all 80 required checks, including 72 isolated browser suites.
Runtime containers exclude development dependencies. Images are published for Linux
amd64 and retain the existing persistent-volume layout.

## 0.0.11

Loading earlier messages now immediately shows a spinner and translated status text.
The feedback covers both network requests and expanding cached messages. Duplicate
requests are blocked while loading; background refreshes retain the busy state, and
a failed request can be retried. Reduced-motion preferences stop the animation while
keeping the status text visible.

Reading older messages keeps the same visible paragraph when conversation snapshots,
older pages or delayed images arrive. If you scroll while a history request is pending,
your current reading position is retained. At the bottom, new content continues to
scroll into view.

The Panda logo and wordmark are vertically aligned in desktop and mobile navigation.
The release also retains the versioned English workspace screenshot in the README.

The image build requires all 80 verification steps. Focused Chromium and WebKit
regressions cover history feedback, retries, cached expansion and reading position.
Images remain available for Linux amd64, with the same persistent-volume layout.

## 0.0.12

Conversation rendering now uses explicit, typed renderers for text, images, questions
and tool activity. New bundled controls have a shared update and disposal contract;
streaming text and history use the same rendering path. Gesture detection, reading
anchors and scroll ownership are separate from message presentation.

Mobile reading remains stable through small upward movements, touch momentum and
background history refreshes. Returning to the bottom resumes following new output.
Full history updates wait for an active gesture to settle, including when streamed
content replaces the original touch target.

Questionnaire selections, text, focus and in-flight submissions survive background
refreshes. Approval controls retain their request state across redraws. Completed
activity no longer leaves a stale processing indicator below the conversation.

Loading earlier messages stays busy until both the request and the visible history
update complete, preventing duplicate page loads while a touch gesture is active.

The image build runs all 80 required verification steps. Focused Chromium and WebKit
checks cover reading position, touch gestures, questionnaires and paged history.
Images remain available for Linux amd64, with unchanged persistent-volume paths.
