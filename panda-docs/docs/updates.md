---
title: Upgrade PandaForce
---

Upgrade to **`hiforceai/panda-force:0.2.20`** with the matching release configuration. Review the [release notes](releases.md#0220) beforehand. For a fresh install, see the [installation guide](installation.md).

## Before upgrading

- **Back up first:** Back up application state, your SQLite/MySQL database, model-account storage, workspaces and attachments ([storage guide](storage.md)). Back up Grok accounts via their existing owner without duplicating rotating refresh tokens across separate homes.
- **Keep project & volume names:** Preserve your Compose project name, `.env`, named volumes and administrator configuration.
- **Check overrides:** Inspect `.env` and your shell for an older `PANDA_FORCE_IMAGE` override and update it to `hiforceai/panda-force:0.2.20` (or your mirrored registry tag).
- **Keep rollback artifacts:** Retain the previous image digest and matching database backup before running schema migrations.

## Upgrade a standard installation

From your existing installation directory:

```bash
docker compose config --images
docker compose pull panda-force
docker compose up -d --no-build
docker compose logs --tail 100 panda-force
```

Verify the target image before recreating containers, and never delete named volumes to troubleshoot startup or login errors.

## Upgrade an installation with Grok account renewal

Include the Grok overlay so `panda-force` and both helper services upgrade together:

```bash
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml config --images
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml pull
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml up -d --no-build
```

Preserve the existing Grok account and socket volumes. If a provider requests re-authentication or an older runtime catalog needs a new entry, see the [Harness Runtimes guide](harness-runtimes.md).

## Verify after upgrading

Sign in with your administrator account, confirm your projects, documents and workspace files, then open **Settings → Harness Runtimes** and run **Check connection** (or the optional **hi** test).

For custom source builds, see [Development container](building.md#development-container). For maintainer release snapshots, see [Maintainer source snapshots](releases.md#maintainer-source-snapshots).
