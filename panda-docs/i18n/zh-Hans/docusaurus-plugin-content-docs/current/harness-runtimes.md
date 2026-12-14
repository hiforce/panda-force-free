---
title: Harness Runtime 配置指南
---

PandaForce 0.2.21 支持**多个 Harness Runtime**。每个运行实例对应一个原生 CLI 引擎与独立账户连接，并提供该引擎的模型列表与推理强度档位。在会话、助理/Bot 以及支持的创作设置中，统一按 **Harness Runtime → 模型 → 推理强度** 选择。

公开的 Rocky Linux 9（`linux/amd64`）镜像内置了**五种 Harness CLI**（**Codex CLI 0.177.4**、**Grok Build 1.0.112**、**ZCode CLI 0.18.0**、**MiniMax Code CLI 0.8.8** 和 **Qwen Code CLI 0.30.0**），同时预装 Miniforge3 / Conda 26.9.4 与完整创作工具链；此外还支持按需接入宿主机或容器版的 **Claude Code** 与 **Antigravity CLI**。

如需在不同 Harness 中配置文档、网页或媒体创作执行器，见 [自建环境的创作配置](self-hosted-creation.md)。

## 支持的运行环境一览

| 引擎 | `0.2.21` 内置 | 容器模式配置 | Linux 宿主机模式配置 |
| --- | --- | --- | --- |
| **Codex CLI**（`0.177.4`） | 是 | 标准 Compose 服务 + `codex login --device-auth` | 启动宿主机守护进程，使用[共享模式](installation.md#use-codex-already-installed-on-the-host)或命名 `codex` socket 配置档 |
| **Grok Build**（`1.0.112`） | 是 | `docker-compose.grok.yml` + 在 `grok-auth` 完成设备登录 | 通过 socket 桥接运行 `grok agent stdio`（复用原生 `GROK_HOME`） |
| **ZCode CLI**（`0.18.0`） | 是 | `docker-compose.zcode.yml` + 挂载私有 Provider JSON | 运行 `zcode app-server --stdio` 并指定宿主机 Provider JSON |
| **MiniMax Code**（`0.8.8`） | 是 | `docker-compose.minimax-code.yml` + `mcode login` | 通过私有 Unix socket 桥接运行 `mcode acp` |
| **Qwen Code**（`0.30.0`） | 是 | `docker-compose.qwen-code.yml` + Provider JSON 与 API Key 文件 | 通过私有 Unix socket 桥接运行 `qwen --acp` |
| **Claude Code** | 可选 | `docker-compose.claude-code.yml` + 原版 CLI、ACP 适配器与账号目录 | 以已登录宿主机用户运行 ACP 适配器（设置 `CLAUDE_CODE_EXECUTABLE`） |
| **Antigravity CLI** | 可选 | `docker-compose.antigravity.yml` + `agy` 完成 Google 登录 | 使用已登录 Google 的宿主机 `HOME` 运行 `agy acp` |

## 安装配套发行版

从 `main` 分支获取安装配置，并启动公开的 `hiforceai/panda-force:0.2.26` 镜像：

```bash
git clone --branch main --depth 1 https://github.com/hiforce/panda-force-free.git
cd panda-force-free
docker compose pull panda-force
docker compose up -d --no-build
```

打开 [http://localhost:8899](http://localhost:8899)，创建管理员账号并选择 SQLite 或 MySQL。应用账号与模型服务商账号完全独立；只需 Docker 和 Compose 即可运行，无需宿主机 CLI 守护进程或 Kubernetes。

<div className="base-image-table">

| 组件 | 用途 | 持久化状态 |
| --- | --- | --- |
| `panda-force` | Web/API 服务、Codex app-server 及按需启动的 ACP 引擎进程 | 应用状态卷、Codex 账户/会话卷、工作区卷 |
| 可选 `grok-auth` | 持有 Grok 账户并调用原生 CLI 自动续期凭据 | 独立私有的 Grok 账户卷 |
| 可选 `grok-auth-socket-init` | 按配置的 UID/GID 一次性初始化 Grok 命名账户卷与 socket 卷 | 在 `grok-auth` 前运行，不执行模型调用 |

</div>

## 启用 Codex

```bash
docker compose exec -it panda-force codex login --device-auth
docker compose restart panda-force
```

标准 Compose 默认将 `CODEX_HOME=/home/codex/.codex` 保存在命名卷中。配置其他兼容 Responses API 的服务商见 [模型服务商](model-providers.md)；复用宿主机已有 Codex 见 [共享模式安装](installation.md#use-codex-already-installed-on-the-host)。

## 启用 Grok Build 与托管账户续期

在同一仓库目录叠加 Grok 配置，三个服务默认使用相同的 `0.2.21` 镜像：

```bash
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml pull
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml up -d
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml \
  run --rm grok-auth grok --no-auto-update login --device-auth
```

完成设备登录后，打开 **设置 → Harness Runtime → Grok Build**，点击 **检查连接**（可按需点击 **hi** 发送一次小型实测请求）。如果已有实例的运行环境列表中尚未出现 Grok，点击 **添加** 并选择 Grok Build 配置档保存即可。

- **自动续期：** `grok-auth` 持有刷新凭据，在访问令牌临近到期时自动调用原生 CLI 续期，无需 SSH 登录宿主机或保持 tmux 会话。
- **最小权限隔离：** `panda-force` 仅挂载私有 socket，每次仅向隔离引擎提供只含访问令牌的快照。
- **宿主机账户目录：** 命名卷同时兼容 Linux 与 Docker Desktop；Linux 运维也可通过 `PANDA_FORCE_GROK_ACCOUNT_HOME_HOST` 绑定已有账户目录（需提前设置与 `PUID`/`PGID` 匹配的私有权限）。

更多 broker 机制与 systemd 服务模板见 [deploy/harness/README.md](https://github.com/hiforce/panda-force-free/blob/main/deploy/harness/README.md)。

## ZCode

`0.2.21` 镜像内置 **ZCode CLI 0.18.0**，支持流式对话、可见思考与工具活动、审批确认以及会话续接。

1. 将 [Provider 配置示例](https://github.com/hiforce/panda-force-free/blob/main/deploy/harness/zcode-provider.example.json) 复制到仓库外的私有路径，填入你的 BigModel Coding Plan API Key，并确保容器运行用户可读。
2. 叠加 ZCode Compose 文件启动（如已启用 Grok，请同时保留 Grok 叠加文件）：

   ```sh
   export PANDA_FORCE_ZCODE_PROVIDER_FILE="$HOME/.config/panda-force/zcode-provider.json"
   docker compose -f docker-compose.yml -f deploy/harness/docker-compose.zcode.yml up -d --no-build
   ```

3. 进入 **设置 → Harness Runtime → 添加**，选择 ZCode 配置档并保存，随后测试连接。

Provider 文件以只读方式挂载，套餐额度以服务商后台为准。

## MiniMax Code

`0.2.21` 镜像内置 **MiniMax Code CLI 0.8.8**（`mcode`）。按 [MiniMax Code Compose 配置](https://github.com/hiforce/panda-force-free/blob/main/deploy/harness/README.md#minimax-code) 启动后，在浏览器完成授权：

- 中国大陆账号：`mcode login --region cn --no-browser`
- 国际站账号：`mcode login --region global --no-browser`

账号目录独立保存在持久卷中。进入 **设置 → Harness Runtime** 添加 **MiniMax Code** 并点击 **检查连接**，即可在会话中选择使用。

- M4 推理强度支持模型默认档及五个显式档位：`low`、`medium`、`high`、`xhigh`、`max`。
- 工具调用默认需人工确认；如需启用 **完全访问**，须在会话中再次选择并确认。

## Qwen Code

`0.2.21` 镜像内置 **Qwen Code CLI 0.30.0**，原生支持 ACP 协议（`qwen --acp`）、可见思考、图片输入、会话续接和统一权限模式。Compose、独立进程工作器及宿主机桥接配置见 [Qwen Code 接入指南](https://github.com/hiforce/panda-force-free/blob/main/deploy/harness/README.md#qwen-code)。

### Qwen 轮中插话

当 Qwen Code 正在处理当前轮次时，你可以直接通过统一的 Harness 轮中插话接口补充指令。PandaForce 会校验投递回执，确保补充消息安全送达而不会重复触发已完成轮次。

在已观察到的工具调用或审批期间，PandaForce 等待原生运行时安全读取输入，不主动打断工具。如果等待超时或原轮次结束，补充内容不会被静默当作新轮次发送；投递结果不确定时不会自动重放，请先查看发送状态再重试。文本插话及工具审批场景已通过固定 CLI 实测；图片插话仍需结合模型进行专项验证，原生插话协议不支持文件链接附件，请在普通下一轮提交这类附件。

### Qwen 本地模型用量 FAQ {#qwen-local-model-usage-faq}

**对接本地 OpenAI 兼容大模型时，为什么会话没有 token 用量统计？**

1. **核对 Provider 配置：** 参考 [Qwen Provider 配置示例](https://github.com/hiforce/panda-force-free/blob/main/deploy/harness/qwen-code-provider.example.json)，填写容器／CLI 实际可达的 `baseUrl`（含 `/v1`）、服务端真实模型 ID 以及独立的私有 API Key 文件。上下文窗口与最大输出上限应与服务端一致（它们与实际 token 消耗是不同概念）。
2. **确认服务端与网关透传 `usage`：** Qwen Code 0.30.0 已自动发送 `stream: true` 与 `stream_options: { "include_usage": true }`。模型服务及中间代理必须在流结束前返回并原样保留包含 `usage` 的最后一个 SSE 数据块：

   ```json
   {"choices":[],"usage":{"prompt_tokens":1200,"completion_tokens":100,"total_tokens":1300}}
   ```

   PandaForce 会直接汇总 Qwen ACP 上报的真实计数，不会把瞬时上下文占用重复计入，也不要求开启遥测。
3. **在新轮次中验证：** 升级后完成一轮新对话再查看用量面板。如果上游未返回真实计数，PandaForce 不会猜测估算，历史缺失轮次也不会自动补算。

_提示：_ 首次带图提问较慢通常是系统指令、工具定义与图片预填充所致，建议先结合服务端计时区分排队、预填充和生成耗时，再决定是否调整上下文或 GPU 参数。

如上游提供缓存和推理计数，也应完整转发。模型服务监控仅用于延迟诊断，并非会话用量统计的必要条件；不要记录私有提示词或 API 密钥。

## 同时使用多个命名实例

配置档指定引擎、可执行文件和账户连接。会话输入区显示的是有名字的运行实例。打开**设置 → Harness Runtime → 添加**，选择已安装的配置档，用容易辨认的名字保存，例如「ZCode 工作」或「Grok 研究」。按需设置可访问的用户和默认模型，检查连接后，在输入区按名字选择。项目内的新建会话可以在首条消息前保存模型。

不同账户使用各自的连接。配置档 ID 在所有供应商之间都要唯一，升级期间请保留原来的 ID。修改实例显示名称时可以沿用其原有 ID。

| 引擎 | 独立账户配置 |
| --- | --- |
| Codex | 每个额外账户使用独立的 app-server Unix socket 和账户目录 |
| Grok Build | 每个账户使用独立的私有目录和续期服务 socket |
| ZCode | 每个账户挂载独立的只读 Provider JSON，模型必须在该文件中声明 |
| Antigravity | 每个 Google 登录使用独立的可写账户目录和管理员提供的 CLI |

在同一条 Compose 命令中保留所有已启用的叠加配置，升级时沿用 Compose 项目名。[两个 ZCode 实例的示例](https://github.com/hiforce/panda-force-free/blob/v0.2.3/deploy/harness/README.md#run-two-zcode-profiles-alongside-codex-and-grok)可与 Codex 和 Grok 一起运行。同一份指南也列出了各引擎的配置字段和容器挂载方式。

## Antigravity CLI

可选的 ACP 连接通过 Google 原生 `agy acp` 进程处理会话。按[本地构建与登录指南](https://github.com/hiforce/panda-force-free/blob/v0.2.3/deploy/harness/README.md#antigravity-cli-on-rocky-9)构建锁定版本的 CLI，挂载私有账户目录，再完成 Google 登录。请核对账户适用的 [Antigravity 条款](https://antigravity.google/terms)。模型与推理强度由该 Google 账户的可用能力决定。

Antigravity 默认会询问需要批准的工具操作。在会话设置中选择**自动批准工具**，即可对下一轮启用 Antigravity 原生的自动批准。进程可以访问的资源仍由应用容器和挂载配置决定。

## 选择宿主机模式或容器模式

独立部署推荐使用**容器模式**；若 Linux 宿主机上已有配置好并登录过的 CLI，可使用**宿主机模式**复用原环境。两种模式可同时启用，只需分配不同的配置档 ID。

- 宿主机模式下，Codex 使用原生守护进程 socket，其余 stdio 引擎通过 `src/server/harness/host-cli.ts` 提供的私有 Unix socket 桥接。
- 将 `PANDA_FORCE_HOST_HARNESS_PROFILES` 设为 JSON 数组，每项包含唯一 `id`、显示名称 `name`、引擎类型 `kind`（`codex`、`grok-build`、`zcode`、`antigravity`、`claude-code`、`minimax-code`、`qwen-code`）及绝对路径 `socketPath`。
- 使用 `deploy/harness/docker-compose.host.yml` 只读挂载 socket 目录，并确保宿主机与容器使用**完全一致的工作区绝对路径**。

完整桥接命令、Claude Code 自定义模型（`ANTHROPIC_CUSTOM_MODEL_OPTION`）及权限模式说明见 [宿主机与容器模式指南](https://github.com/hiforce/panda-force-free/blob/main/deploy/harness/README.md#host-and-container-modes)。

## 运行实例与连接器

打开 **设置 → 运行实例**，查看连接来源、默认模型、连接状态和默认实例。点击添加运行实例，选择管理员已配置的宿主机 socket、Panda 本地进程／容器或远程连接。编辑页按连接配置、模型与推理、使用范围分组。测试消息会实际调用模型；默认实例不能禁用或删除。

如需独立 Codex Responses 或 Qwen Chat Completions 模型服务，打开 **工具 → 连接器**（`/tools/connectors`），配置并验证管理员允许的模型地址，然后在添加兼容运行实例时绑定连接器。Git 连接器支持 HTTPS 与 SSH；SSH 保存前应核对观测到的主机指纹。项目会话通过 **添加 → 添加连接器** 将已授权仓库准备到项目独立代码目录，保留已有工作。[配置示例](https://github.com/hiforce/panda-force-free/blob/main/deploy/harness/README.md#multiple-named-instances-and-system-connectors)。

## 配置创作能力

进入 **设置 → Harness Runtime**，编辑目标运行实例并展开 **创作能力** 分组：

- 开启 **用于创作**，即可将受支持的本地实例（例如本地 Qwen Code 0.30.0 或兼容的本地模型连接器）加入创作面板可选列表，不影响已有普通会话设置。
- 仅在所选模型确实支持视觉输入时开启 **图像理解**。
- 创作通过受控本地工具生成文档、幻灯片和网页；原生图片或视频仍需要已验证的渲染器或单独配置的媒体执行器。无法访问本地受控 MCP 端点的宿主机 socket 配置档仅用于普通会话。

## 核对镜像、切换引擎与账户备份

在容器内检查当前镜像与工具版本：

```bash
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml config --images
docker compose exec panda-force codex --version
docker compose exec panda-force grok --no-auto-update --version
docker compose exec panda-force panda-tools doctor
```

- **会话内切换引擎：** 等待当前轮完成后再切换，PandaForce 会自动交接选定上下文并保留工作区文件。
- **升级与镜像覆盖：** `PANDA_FORCE_IMAGE` 可统一覆盖应用与 Grok 辅助服务镜像（支持私有仓库与摘要），`PANDA_FORCE_PULL_POLICY` 控制拉取策略。升级时务必保留原 Compose 项目名与数据卷，并提前做好状态、账户与工作区备份。

## 源码开发

需要自行定制镜像的开发者请参阅 [容器构建指南](building.md#development-container)（包含 Grok 叠加配置说明）。

## 可选的创作执行器

需要配置创作执行器时，启动媒体、Harness 进程和终端工作服务。使用以下 Compose 扩展，并沿用已有安装的项目名称和数据卷。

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

从侧栏打开 **执行器** 选择供应商与模型。可在 **设置 → 凭证** 管理可复用的供应商凭证。CLI 执行器需要在媒体工作服务中安装相应的 CLI 包，并配置其清单。
