---
title: 安装、登录与数据库选择
---

## 运行方式与引擎位置 {#understand-what-runs-where}

PandaForce 提供浏览器工作台，并通过所选的 **Harness Runtime** 调度底层 AI 引擎。`0.2.21` 公开镜像已内置 **Codex CLI 0.171.0**、**Grok Build 1.0.89**、**ZCode CLI 0.17.1**、**MiniMax Code CLI 0.8.2**、**Qwen Code CLI 0.29.6**、**Miniforge3 / Conda 26.9.4** 以及完整创作工具链。PandaForce 管理员账号与各模型服务商账号完全独立。

多引擎配置（Grok Build、ZCode、MiniMax Code、Qwen Code、Claude Code、Antigravity）见 [Harness Runtime 配置指南](harness-runtimes.md)。下方「共享模式」专门针对宿主机已有的 Codex 守护进程。

| 选择项 | 可选方案 |
| --- | --- |
| **PandaForce 运行位置** | 宿主机直接运行、Docker Compose（推荐）或 Kubernetes |
| **执行任务的 Codex** | 容器内独立进程（`isolated`，默认），或连接 Linux 宿主机已有 Codex 守护进程（`shared`） |

默认的 `isolated` 模式下，浏览器访问容器内的 PandaForce，由容器自行启动 Codex；`shared` 模式下，PandaForce 仍在容器中运行，但通过挂载的 Unix socket 将请求转发给宿主机已启动的 Codex。

## 安装公开镜像

当前发行镜像为 **`hiforceai/panda-force:0.2.22`**（**Linux amd64**，Rocky Linux 9），宿主机只需安装 Git 和 Docker（含 Compose）。

```bash
git clone --branch main --depth 1 https://github.com/hiforce/panda-force-free.git
cd panda-force-free
docker compose pull panda-force
docker compose up -d --no-build
docker compose logs panda-force
```

打开 **http://127.0.0.1:8899** 创建管理员账号（密码至少 6 位，需包含大小写字母和数字）。若引导页提示输入安装验证码，可从容器启动日志查看。

随后在容器内登录 Codex 账号：

```bash
docker compose exec -it panda-force codex login --device-auth
docker compose restart panda-force
```

默认端口仅监听本机回环地址，远程访问请自行配置 SSH 隧道或 HTTPS 反向代理。应用状态、模型账号和工作区分别保存在独立命名卷中；替换或升级已有实例前，请先阅读 [存储与备份](./storage.md)。如需接入自定义兼容服务商，见 [模型服务商](./model-providers.md)。

## 本地工具的共享内存

官方 Docker Compose 部署默认将 `/dev/shm` 共享内存上限设为 **8 GiB**。这不是启动时预分配的内存；实际占用才计入可用内存及容器内存限制。请为应用、工具进程及实际共享内存用量留出足够的 RAM。Docker Desktop 用户还需确认 Docker 虚拟机内存充足。

需要调整时，在现有 `.env` 中设置 `PANDA_FORCE_SHM_SIZE`，例如小内存机器使用 `4g`，内存充足时使用 `12g`。直接运行 Docker 镜像时，创建容器需提供 `--shm-size=8g`，因为镜像自身无法设定容器运行时的共享内存挂载。调整后等待正在执行的工作完成，再执行 `docker compose up -d` 重建容器，仅重启原容器不会更改挂载容量。

查看实际容量：

```bash
docker compose exec panda-force df -h /dev/shm
```

Kubernetes 部署使用 [Kubernetes 模板](/kubernetes/) 中带容量上限的内存卷，无需给应用增加 mount 权限。

## 启用更多 Harness Runtime

- **Grok Build：** 在同一目录叠加 [Grok 账户服务配置](harness-runtimes.md#启用-grok-build-与托管账户续期)，即可启用原生凭据自动续期，无需保持宿主机终端会话。
- **ZCode、MiniMax Code、Qwen Code、Claude Code 与 Antigravity：** 请按 [Harness Runtime 配置指南](harness-runtimes.md) 启用对应 Compose 叠加文件或宿主机桥接配置。

## 首次选择数据库

创建首个管理员后，可在引导页选择 **使用 SQLite** 或 **配置 MySQL**：

- **SQLite（默认）：** 数据直接存入应用状态卷，无需额外数据库服务。日后随时可在 **设置 → 存储与日志** 中迁移至 MySQL。
- **MySQL：** 准备一个专用空数据库和具备建表与读写权限的用户，填写**容器内可访问的**主机地址、端口、库名与凭据（同一 Compose 网络内请使用服务名；容器内的 `localhost` 指向容器自身）。支持开启 TLS 证书验证并挂载自定义 CA 文件。

按 **测试连接 → 审阅迁移 → 迁移到 MySQL** 即可完成切换。若连接校验失败，系统会保留原数据库配置供修正重试。迁移过程中会自动备份 SQLite、暂停写入、校验数据（含管理员账号与会话撤销记录）并重启切换至 MySQL。模型账号、附件和工作区文件仍保留在各自数据卷中，备份时需同时覆盖数据库与数据卷。

## 使用宿主机已有 Codex {#use-codex-already-installed-on-the-host}

在已登录 **Codex CLI 0.171.0** 的 Linux Docker 宿主机上，共享模式可通过 Unix socket 复用宿主机 `codex app-server`，无需在容器内重复登录。

请使用实际运行 Codex 的同一 Linux 用户执行（如有自定义 `CODEX_HOME` 请保持环境变量一致）：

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

使用共享模式的关键要点：

- **路径完全一致：** 工作区必须在宿主机和容器内挂载到**相同的绝对路径**，否则附件读取和文件操作会失效。
- **Socket 目录与权限：** 上例先解析控制 socket 的软链接并挂载其父目录，确保宿主机守护进程重启后仍可重连；容器需以相同 `UID:GID` 运行（Rootless Docker 或 SELinux 需另行配置挂载权限）。
- **凭据边界：** 宿主机模型凭据保留在宿主机本地；工作区内的 `.panda-force` 存放本地应用状态与附件，请勿提交到 Git，也不要把控制 socket 暴露到网络。

## 手机访问

通过你部署的 HTTPS 地址访问 PandaForce：

- **iPhone（Safari）：** 点击 **分享 → 添加到主屏幕**（如提示请开启「作为 Web App 打开」），即可获得无浏览器地址栏的独立应用体验。
- **Android：** 在浏览器菜单中选择 **安装应用** 或 **添加到主屏幕**。

主屏幕应用与普通浏览器标签页的登录态相互独立，且仍需保持与服务器的网络连接。

## 源码开发

如需从源码直接运行或自行构建镜像，请参阅 [开发指南](building.md#run-from-source)。
