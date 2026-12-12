---
title: Install and sign in
---

## Understand what runs where

PandaForce serves the browser interface and dispatches tasks through your selected Harness Runtime. The `0.2.21` container bundles **Codex CLI 0.171.0**, **Grok Build 1.0.89**, **ZCode CLI 0.17.1**, **MiniMax Code CLI 0.8.2**, **Qwen Code CLI 0.29.6**, **Miniforge3 / Conda 26.9.4** and the creative toolchain. Your PandaForce administrator account and model-provider logins are completely independent.

For multi-engine setup (Grok Build, ZCode, MiniMax Code, Qwen Code, Claude Code and Antigravity), see the [Harness Runtimes guide](harness-runtimes.md). The shared host-daemon option below applies specifically to Codex.

| Decision | Options |
| --- | --- |
| **Where PandaForce runs** | Directly on a host, in Docker Compose, or in Kubernetes |
| **Which Codex executes tasks** | Container-managed Codex (`isolated`, default) or an existing Codex daemon on the Linux host (`shared`) |

In the default `isolated` arrangement, PandaForce runs Codex inside the same container. In `shared` mode, PandaForce still runs in Docker, but forwards work to an existing host Codex daemon over a mounted Unix socket.

## Start the published container

The current release is **`hiforceai/panda-force:0.2.22`** (**Linux amd64**, Rocky Linux 9). You only need Git and Docker with Compose on the host.

```bash
git clone --branch main --depth 1 https://github.com/hiforce/panda-force-free.git
cd panda-force-free
docker compose pull panda-force
docker compose up -d --no-build
docker compose logs panda-force
```

Open **http://127.0.0.1:8899** and create your administrator account (at least 6 characters, including uppercase, lowercase and a number). If setup asks for an installation code, read it from the private container startup logs.

Next, sign in to your Codex account inside the container:

```bash
docker compose exec -it panda-force codex login --device-auth
docker compose restart panda-force
```

The default port binds to `127.0.0.1` only; configure an HTTPS reverse proxy or SSH tunnel for remote access. Application state, model accounts and workspaces persist in named Docker volumes—see [Storage and backups](./storage.md) before replacing an existing installation.

## Shared memory for local tools

The official Docker Compose deployment sets `/dev/shm` to an **8 GiB** upper limit by default. That size is not reserved at startup; actual shared-memory use counts toward the available RAM (and any container memory limit). Plan enough RAM for the application and its tools in addition to the shared memory you expect to use. On Docker Desktop, ensure the Docker VM has sufficient memory.

To override the default, set `PANDA_FORCE_SHM_SIZE` in your existing `.env` (for example `4g` on a smaller machine or `12g` when sufficient RAM is available). Direct Docker installations must set `--shm-size=8g` at container creation, because an image cannot change the container runtime's shared-memory mount. After saving any adjustment, wait for active work to finish and recreate the container with `docker compose up -d`; restarting the same container is not enough to change its mount.

Check the actual capacity:

```bash
docker compose exec panda-force df -h /dev/shm
```

Kubernetes installations use the bounded memory-backed volume in the [Kubernetes templates](./kubernetes.md). Do not grant extra mount privileges inside the application.

## Enable additional Harness Runtimes

- **Grok Build:** Add the [Grok account-service overlay](harness-runtimes.md#enable-grok-build-with-managed-account-renewal) from the same checkout to enable automatic native credential renewal without a host terminal session.
- **ZCode, MiniMax Code, Qwen Code, Claude Code & Antigravity:** Follow the [Harness Runtimes guide](harness-runtimes.md) to enable bundled overlays or host-bridge profiles.

## Choose the database on first installation

After creating the administrator account, choose **Use SQLite** or **Configure MySQL**:

- **SQLite (default):** Stored inside the application state volume with no extra service required. You can switch to MySQL later in **Settings → Storage and logs**.
- **MySQL:** Prepare an empty database and a user with table-creation/read-write privileges. Enter a hostname reachable **from inside the PandaForce container** (use the Compose service name on a shared Docker network; `localhost` inside the container refers to the container itself). Configure TLS server-certificate verification and an optional mounted CA file if needed.

Click **Test connection**, then **Review migration** and **Move data to MySQL**. If validation fails, your current backend stays active so you can fix settings and retry. During migration, PandaForce backs up SQLite, pauses writes, copies and verifies application tables (including administrator credentials and session revocations), and restarts onto MySQL. Model accounts, attachments and workspace files stay in their own volumes, so back up both the database and Docker volumes.

## Use Codex already installed on the host

On a Linux Docker host with an existing Codex login (**Codex CLI 0.171.0** tested), shared mode connects the container to the host `codex app-server` over a Unix socket without creating a second login.

Run the commands below as the same Linux user who owns the Codex login (preserving any custom `CODEX_HOME`):

```bash
codex app-server daemon start

export PANDA_FORCE_HOST_WORKSPACE="$(pwd -P)"
export PANDA_FORCE_HOST_SOCKET="$(readlink -f "${CODEX_HOME:-$HOME/.codex}/app-server-control/app-server-control.sock")"
mkdir -p "$PANDA_FORCE_HOST_WORKSPACE/.panda-force/model-state"
test -S "$PANDA_FORCE_HOST_SOCKET"

docker run -d --name panda-force-host --restart unless-stopped \
  --shm-size=8g \
  --user "$(id -u):$(id -g)" \
  -p 127.0.0.1:8899:8899 \
  --mount "type=bind,src=$PANDA_FORCE_HOST_WORKSPACE,dst=$PANDA_FORCE_HOST_WORKSPACE" \
  --mount "type=bind,src=$(dirname "$PANDA_FORCE_HOST_SOCKET"),dst=/run/panda-force/codex-control,readonly" \
  -e HOST=0.0.0.0 -e PORT=8899 \
  -e HOME="$PANDA_FORCE_HOST_WORKSPACE" \
  -e CODEX_HOME="$PANDA_FORCE_HOST_WORKSPACE/.panda-force/model-state" \
  -e PANDA_FORCE_HOME="$PANDA_FORCE_HOST_WORKSPACE/.panda-force" \
  -e PANDA_FORCE_ATTACHMENT_ROOT="$PANDA_FORCE_HOST_WORKSPACE/.panda-force/attachments" \
  -e PANDA_FORCE_CWD="$PANDA_FORCE_HOST_WORKSPACE" \
  -e PANDA_FORCE_REVIEW_ROOT="$PANDA_FORCE_HOST_WORKSPACE" \
  -e PANDA_FORCE_APP_SERVER_MODE=shared \
  -e PANDA_FORCE_APP_SERVER_SOCKET="/run/panda-force/codex-control/$(basename "$PANDA_FORCE_HOST_SOCKET")" \
  -e PANDA_FORCE_AUTH_MODE=password \
  hiforceai/panda-force:0.2.22

docker logs panda-force-host
```

Key requirements for shared mode:

- **Identical workspace paths:** Mount the workspace at the **exact same absolute path** on host and container so attachments and file edits resolve consistently.
- **Socket mount & permissions:** Resolving the control-socket symlink and mounting its parent directory keeps the socket working across daemon restarts. Run the container with matching host `UID:GID` (rootless Docker or SELinux may require extra mount options).
- **Isolated secrets:** Host model credentials stay on the host; `.panda-force` inside the workspace stores local app state and attachments—keep it private and out of Git. Never expose the control socket over a network.

## Connecting from Kubernetes

Downloadable manifests for `isolated`, `shared` and `cluster` deployments are in [Kubernetes deployment](./kubernetes.md).

Because Pods cannot see host Unix sockets automatically, running `shared` mode in Kubernetes requires:

- Pinning the Pod to the node running the Codex daemon (`nodeSelector` or required node affinity).
- Mounting the resolved socket parent directory via `hostPath` with a compatible `UID`/`GID`.
- Mounting workspaces and attachment directories at identical absolute paths on host and container.
- Setting `PANDA_FORCE_APP_SERVER_MODE=shared` and `PANDA_FORCE_APP_SERVER_SOCKET` to the in-container socket path.

## Install on your phone

Access PandaForce over your HTTPS address:

- **iPhone (Safari):** Tap **Share → Add to Home Screen** (enable **Open as Web App** when prompted) for a full-screen app experience with light/dark launch screens.
- **Android:** Choose **Install app** or **Add to Home screen** from the browser menu.

Home-screen apps keep their own sign-in storage separate from regular browser tabs and still require a live connection to your server.

## Source development

To run from source or build a custom container image, see the [development guide](building.md#run-from-source).
