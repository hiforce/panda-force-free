---
title: State, files and backups
---

PandaForce stores application state in `$HOME/.panda-force` for source installs and `/var/lib/panda-force` inside containers. Configuration, logs and the business database stay separate from project workspaces and model-engine state.

- **Database:** SQLite stores project and business metadata at `data/projects.sqlite` under the state root. With MySQL selected, business records move to MySQL while workspace files and model state remain on their respective volumes.
- **Composer uploads:** Local uploads are saved under the selected working directory (`<working-directory>/attachments/`). Legacy clients that omit a working directory continue using `$CODEX_HOME/panda-force-uploads` (or `PANDA_FORCE_ATTACHMENT_ROOT`).

## Attachment working directories

Every shared workspace uses one consistent layout:

```text
<working-directory>/attachments/
  input/<upload-id>/<original-filename>
  work/<session-id>/
  output/<session-id>/
```

- **Isolation & persistence:** Upload IDs prevent filename collisions, and processing/output folders are isolated per session. Files remain in the workspace volume after a conversation ends.
- **Identical paths required:** The web service and engine must see the workspace at the **exact same absolute path** backed by persistent storage. PandaForce writes a marker at `attachments/.panda-attachments.json` to detect mount mismatches.
- **Delivery boundaries:** Container-private paths, host-only `/mnt/data` and `/tmp` are not valid delivery targets. Copy generated results into `attachments/output/<session-id>/` before linking them. Symlinked attachment directories and paths outside configured roots are rejected.

## S3-compatible storage for saved originals

In **Settings → Storage**, administrators can store new creative originals (images, videos, presentations, web pages and other artifacts) locally or in an **S3-compatible bucket**.

### Setup & credentials

- Choose which content types route to S3, then enter the bucket, region, optional object prefix and credentials (plus optional custom endpoint and path-style addressing; leaving endpoint empty uses regional AWS S3).
- Local storage is the default. Changing connections never migrates existing files—prior originals stay at their recorded locations, and a credential-repair form lets you rotate keys on older connections.
- Secret keys stay on the server (leaving secret fields blank preserves saved values). The connection requires read, write and cleanup permissions, including object-version access when bucket versioning is enabled.

### Access, signed links & sharing

- Viewing and downloading require application login and project authorization, after which PandaForce redirects the browser to a **temporary signed S3 URL** (computed locally, reused for up to 24 hours) so bytes stream directly from object storage to the browser. The configured S3 endpoint must therefore be reachable from the browser.
- Gallery thumbnails remain generated and served by PandaForce without requiring bucket image-processing rules.
- **Get image link / Get file link** reveals a shareable signed URL with its exact expiry (up to 24 hours). Anyone holding an issued URL can access it until expiry (or until permanent deletion removes its object versions).

### Trash, deletion & backups

- Moving a file to **Trash** keeps its S3 objects recoverable. **Delete permanently** queues irreversible cleanup of the asset's known object versions with durable retries across restarts.
- Original-storage configuration, encrypted credentials and cleanup journals live in `<PANDA_FORCE_HOME>/original-storage` (override the parent with `PANDA_FORCE_ORIGINAL_STORAGE_PARENT` if needed). This is independent of static CDN settings and conversation attachments. Back up application metadata alongside your S3 bucket.

## Managed project folders

| Setting | Default | Purpose |
| --- | --- | --- |
| `PANDA_FORCE_PROJECTS_ROOT` | `<PANDA_FORCE_HOME>/projects` (Compose: `/home/codex/workspace/projects`) | Parent directory for `<project-code>/` workspaces. |
| `PANDA_FORCE_ALLOW_EXTERNAL_DIRECTORIES` | `true` | Set to `false` to restrict browser directory and session browsing to `PANDA_FORCE_PROJECTS_ROOT`. |

- `PANDA_FORCE_PROJECTS_ROOT` is a path **inside the container** and must sit on persistent storage. Shared host engines require the exact same absolute path on both host and container.
- Disabling external directories restricts browser visibility (restart and refresh after changing); native engine command permissions still apply independently.

## Volumes and backups

The Compose service `panda-force` (`hiforceai/panda-force:0.2.21`) uses three named volumes (prefixed by Compose project name):

- `panda-force-state` — application config, logs, original-storage metadata and SQLite database
- `panda-force-model-state` — Codex configuration and sessions
- `panda-force-workspace` — managed projects and workspace files

When using the Grok overlay, two additional volumes are created: the private Grok account volume (owned by `grok-auth`) and a socket volume (communication state only—not an account backup).

- **Reuse existing volumes:** Set `PANDA_FORCE_STATE_VOLUME_NAME`, `PANDA_FORCE_MODEL_VOLUME_NAME` and `PANDA_FORCE_WORKSPACE_VOLUME_NAME`.
- **Bind host directories instead:** Set `PANDA_FORCE_HOME_HOST`, `PANDA_FORCE_MODEL_HOME_HOST` and `PANDA_FORCE_WORKSPACE_HOST`.
- **Back up safely:** Back up the database (SQLite online backup or full stopped copy including WAL/SHM, or standard MySQL dumps), model state and workspace volumes separately. Note that `docker compose down` preserves named volumes, whereas `docker compose down --volumes` deletes them.

Logs are written to stdout/stderr and rolling files—keep them private and redact sensitive details before sharing. See [Upgrade PandaForce](updates.md) before changing versions.
