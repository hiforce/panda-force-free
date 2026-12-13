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

当前发行镜像为 **`hiforceai/panda-force:0.2.24`**（**Linux amd64**，Rocky Linux 9），宿主机只需安装 Git 和 Docker（含 Compose）。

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
  hiforceai/panda-force:0.2.24

docker logs panda-force-host
```

使用共享模式的关键要点：

- **路径完全一致：** 工作区必须在宿主机和容器内挂载到**相同的绝对路径**，否则附件读取和文件操作会失效。
- **Socket 目录与权限：** 上例先解析控制 socket 的软链接并挂载其父目录，确保宿主机守护进程重启后仍可重连；容器需以相同 `UID:GID` 运行（Rootless Docker 或 SELinux 需另行配置挂载权限）。
- **凭据边界：** 宿主机模型凭据保留在宿主机本地；工作区内的 `.panda-force` 存放本地应用状态与附件，请勿提交到 Git，也不要把控制 socket 暴露到网络。

## 项目代码库与共享目录 {#project-git-checkouts}

在 **设置 → 凭证**（`/settings/credentials`）按类型管理 AI 供应商、Git、模型接口、对象存储和 SSH 主机。个人密钥与管理员管理的连接保持隔离。项目成员不会收到 Git 令牌。

1. 管理员选择 **Git 仓库 → 添加凭证**。HTTPS 只填写名称、用户名或邮箱和密码或访问令牌，无需填写地址。使用项目令牌时填写配套的令牌用户名。
2. 打开项目的 **代码库** 列表，点击 **添加代码库**，粘贴完整 HTTPS 克隆地址并选择凭证。默认勾选 **添加后自动下载代码**，取消勾选可先保存，之后从列表下载。可重复添加多个仓库。下载时由目标 Git 服务验证。不同项目和已获准的主机均可复用同一凭证，提交前请核对目标主机。
3. SSH 需填写仓库地址并独立核实主机指纹。在项目对话中通过 **+** 引用已有工作副本。轮换时在凭证页更新。

管理员可以在 **设置 → 当前容器 SSH 公钥** 生成专用的 Ed25519 密钥。把公钥添加到目标仓库的部署密钥中。添加代码库时填写 SSH 克隆地址，选择 **使用本容器 SSH 密钥**，再单独核对 Git 服务器的指纹。编辑 Git 凭证时也可以选择此密钥。同一安装实例的应用副本共用该密钥，备份时请同时保存加密的连接器记录及其加密密钥。宿主机终端不会自动获得此凭证。

仅在应用负责检出代码的模式下，运维人员可在状态目录的 `config/git-agent` 中配置专用 OpenSSH 代理，也可用 `PANDA_FORCE_GIT_AGENT_DIR` 指定绝对目录。目录权限设为 0700，Ed25519 公钥 `identity.pub` 和代理套接字 `agent.sock` 与目录属主一致。代理只加载这一把密钥，并限定允许访问的 Git 服务器。私钥保留在宿主机，每个副本需能使用本地套接字和 `ssh-add`。已生成的应用密钥优先使用。若已配置的代理掉线或公钥不匹配，恢复代理后方可继续使用。

首次下载检出远端默认分支，保存在 `<项目目录>/code/<仓库名>`。在列表中检查本地目录和来源，或选择 Pull 从远端同名分支快进更新当前分支。工作区有未提交修改或分支分叉时，先在本地处理再重试。移除仓库会保留磁盘上的文件。

### 宿主机与容器的配置

共享 Socket 只传递请求。请把项目根目录以**相同绝对路径**读写挂载到容器，确保应用用户与宿主机执行用户均有读写权限。已配置 Harness 进程 Socket（`PANDA_FORCE_HARNESS_PROCESS_SOCKET`）的部署会自动使用服务端下载。若仅共享 Codex App Server，且两端网络隔离，在已有 Compose 服务下合并以下配置，保留原 Socket 和数据卷。

```yaml
environment:
  PANDA_FORCE_PROJECTS_ROOT: /srv/projects
  PANDA_FORCE_GIT_CHECKOUT_ONLY: "true"
volumes:
  - /srv/projects:/srv/projects:rw
```

应用容器负责 Git 认证和下载。宿主机可以编辑文件、查看差异和本地提交。连接器不会为宿主机上的拉取或推送提供凭证。两端的 `127.0.0.1` 不互通，无需对外开放代理端口。

- **下载不可用** — 检查是否设置了 `PANDA_FORCE_DISABLE_GIT_WORKSPACE_CONNECTORS`。要使用此功能请移除该变量，字符串 `false` 也会禁用。检查项目权限、连接器是否启用并通过测试。
- **自建 Git 服务** — 从应用容器检查 DNS 和端口。默认允许 GitHub、GitLab.com、e.coding.net 和 cnb.cool 的 22、443 端口。自定义 `PANDA_FORCE_GIT_CONNECTOR_ENDPOINTS` 会替换默认列表，例如 `["git.example.org:2222","github.com:443"]`。SSH 主机指纹需通过独立渠道核实。修改环境变量后重建应用容器。
- **下载成功但会话看不到** — 依次核对项目目录、两端挂载、用户权限和会话目录限制。在一端创建临时文件，确认另一端可读后删除。不要将密钥放进仓库、会话或 Git URL。

## 项目远程 SSH 命令

在项目会话中打开 **＋ → 远程 SSH**，选择已注册的主机，核对账号和端口，点击「授权给此项目」。授权只允许具备工作台管理权限和项目贡献权限的连接所有者使用。编辑或移除连接会使原授权失效。

可将主机信息加入草稿，请助手建议命令。点击助手回复中 Shell 代码块旁的「远程 SSH」，检查命令全文与目标主机，确认后执行。服务端核对已保存的主机指纹并使用托管凭证，模型不会收到该凭证。输出可在本地检查并删减，确认后再加入草稿。

单次命令以非交互方式运行，连接限时 15 秒，最多显示 32 KiB 输出。连接中断后请先核对远端状态。撤销授权不会回滚已执行的操作。近期操作记录包含时间、目标、命令摘要和退出码。交互操作请使用原有远程终端。

## 手机访问

通过你部署的 HTTPS 地址访问 PandaForce：

- **iPhone（Safari）：** 点击 **分享 → 添加到主屏幕**（如提示请开启「作为 Web App 打开」），即可获得无浏览器地址栏的独立应用体验。
- **Android：** 在浏览器菜单中选择 **安装应用** 或 **添加到主屏幕**。

主屏幕应用与普通浏览器标签页的登录态相互独立，且仍需保持与服务器的网络连接。

## 源码开发

如需从源码直接运行或自行构建镜像，请参阅 [开发指南](building.md#run-from-source)。

## 项目记忆来源

在设置中打开项目记忆，选择项目并启用自动整理。选择“仅用户消息”或“用户消息和 AI 重要总结”并保存。变更对后续轮次和手动重新整理的已保留历史生效。采用 AI 结论前请核对原回复。
