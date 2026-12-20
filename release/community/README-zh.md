<p align="center">
  <img src="./panda-docs/static/img/readme-hero-zh-CN.svg" width="1200" alt="PandaForce — 小熊猫，大功夫。用技能创作，让 Bot 干活。" />
</p>

<p align="center">
  <a href="https://github.com/hiforce/panda-force-free/tree/v0.2.28"><img src="https://img.shields.io/badge/Release-v0.2.28-2496ED" width="105" height="20" alt="发行版 v0.2.28" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/hiforce/panda-force-free?label=License" alt="MIT 许可证" /></a>
  <a href="./src"><img src="https://img.shields.io/badge/TypeScript%20%2B%20JS-3178C6?logo=typescript&amp;logoColor=white" alt="开发语言：TypeScript 和 JavaScript" /></a>
  <a href="https://hub.docker.com/r/hiforceai/panda-force/tags"><img src="https://img.shields.io/badge/Docker-Linux%20amd64-2496ED?logo=docker&amp;logoColor=white" alt="Docker Hub 镜像，支持 Linux amd64" /></a>
  <a href="./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/harness-runtimes.md"><img src="https://img.shields.io/badge/Protocols-ACP%20%2B%20JSON--RPC-6E56CF" alt="运行协议：ACP 和 JSON-RPC" /></a>
</p>

<p align="center"><a href="./README.md">English</a> · <a href="#核心能力">核心能力</a> · <a href="#先来做点好玩的">体验创作</a> · <a href="#快速开始">快速开始</a> · <a href="#认识你的-bot">配置 Bot</a> · <a href="#panda-cli">Panda CLI</a> · <a href="./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/features.md">完整功能</a></p>

PandaForce 是一个可自行部署的 AI 工作台。用可复用的技能把想法变成插画、幻灯片、网页和文档；在同一套界面下切换多个 AI 编程引擎；再通过持久可靠的 Bot API，把重复工作交给专属熊猫助理自动完成。

**当前版本：** `v0.2.28` · [版本说明](./RELEASE_NOTES-zh.md)

项目记忆支持按主题浏览。开启自动整理后，系统会自动去重，并在模型复核后合并互补信息。每批变更均可查看来源和撤销。

新会话会自动回忆项目关键信息，Codex 可主动查询相关细节。回复完成后，“思考中”提示会及时消失。

项目记忆由模型判断哪些事件、照片和用户确认值得保留。整理失败时不再把提问原文存为记忆。

支持在项目会话中确认并执行 SSH 命令，也可选择将 AI 的重要总结纳入项目记忆。

支持管理项目仓库、复用 Git 凭证和跟踪模型用量。[Git 配置指南](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md)

## 核心能力

- **技能与创作中心** — 结合提示词与参考资料，直接生成图片、可编辑 PPTX 幻灯片、独立 HTML 网页、无声动态图文视频和富文本文档。按分类浏览、安装并组合技能，告别每次从空白提示词重来。
- **多引擎运行环境（Harness Runtime）** — 统一接入 **Codex CLI**、**Grok Build**、**ZCode**、**MiniMax Code**、**Qwen Code**，并支持按需接入宿主机或容器版的 **Claude Code** 与 **Antigravity**。当前轮结束后可平滑切换引擎，工作区文件与选定上下文自动衔接。
- **Bot 助理与自动化** — 为每只熊猫设定名称、头像、人格、工作规则和限定作用域的 API Key。支持持续对话、RSS/Gmail/Slack 定时流程，以及带幂等保护、人工复核与失败恢复的外部任务 API。
- **项目与知识工作流** — 在持久化的项目目录中串联对话、文档、文件、来源采集、搜索与项目记忆。桌面端与手机端完整支持英文、简体中文、香港繁体和台湾繁体。

“教熊猫学功夫”指的是沉淀和扩展这些可复用的技能、插件与工具，而非在后台偷偷训练模型。使用你自己的模型凭据，按需开启所需工具即可。[技能](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/features.md#技能与技能包) · [插件](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/features.md#模板主题与扩展) · [模型配置](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/model-providers.md) · [查看完整功能 →](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/features.md)

<details>
<summary><strong>界面截图：会话、项目记忆、技能与文档</strong></summary>

_以下截图基于当前源码与虚构演示数据截取。_

**每个创意，都有适合的一招**

![PandaForce 技能库，使用虚构演示数据渲染](./panda-docs/static/img/skills-zh-CN.webp?v=readme-20261119)

**把注意力留给内容**

![PandaForce 项目文档编辑器，使用虚构演示数据渲染](./panda-docs/static/img/documents-zh-CN.webp?v=readme-20261119)

**换到手机，也能继续**

<img src="./panda-docs/static/img/mobile-zh-CN.webp?v=readme-20261119" width="320" alt="手机上的 PandaForce 文档阅读界面" />

**在电脑与手机上使用 AI 编程会话**

![PandaForce 桌面编程会话示例（演示数据）](./panda-docs/static/img/conversation-zh-CN.webp)

<img src="./panda-docs/static/img/conversation-mobile-zh-CN.webp" width="320" alt="PandaForce 手机端编程会话" />

**探索项目记忆**

[项目记忆指南](./panda-docs/docs/project-memory.md) · [离线记忆图谱演示](./panda-docs/static/demos/project-memory-atlas.html)（下载后在浏览器中打开）。

![项目记忆图谱示例，展示关联记录及来源](./panda-docs/static/img/project-memory-atlas-zh-CN.webp)

</details>

## 先来做点好玩的

### “请介绍一下希腊历史，漫画形式。”

打开 **创作**，选择 **知识插图策划** 技能（`science-illustration`），告诉熊猫你要一张**图片**：

> 请介绍一下希腊历史，漫画形式。做成八格中文漫画，每格有年代、标题和一句说明。

<p align="center">
  <a href="./panda-docs/static/img/greek-history-comic-zh-CN.png"><img src="./panda-docs/static/img/greek-history-comic-zh-CN.png" width="600" alt="为 PandaForce 中文 README 重新绘制的八格希腊历史漫画，从爱琴文明到现代共和国" /></a>
</p>

_这是为本 README 生成的中文插画示例，点击可查看原始 PNG。知识类生成内容在使用前仍建议审阅。_

想继续打磨？直接在同一次创作里追问，对话记录和历史版本会自动关联保留：

> 对话更有趣一些，保留时间线，文字再大一点。

技能负责梳理故事与画面结构，已配置的模型和绘图工具负责直接输出成品图片，而不是只给出一份文字脚本。同样的流程也适用于时间线图解、幻灯片或产品落地页：

| 想创作什么     | 可以保留什么                     |
| -------------- | -------------------------------- |
| 插画、知识图解 | 图片预览与原始图片文件           |
| 幻灯片         | 可编辑 PPTX 与可用预览           |
| 网页           | 独立 HTML 源文件与隔离网页预览   |
| 动态图文       | 基于支持场景合成的无声 MP4       |
| 写作、研究     | 可编辑文档，以及关联的参考来源   |

具体产出取决于已配置的模型与渲染工具。视频目前支持**无声动态排版**，并非通用文生电影服务。

## 快速开始

从 **`main` 分支** 获取安装配置，运行 **`hiforceai/panda-force:0.2.28`** 镜像（**Linux amd64**，Rocky Linux 9）。镜像内置 **Codex CLI 0.177.4**、**Grok Build 1.0.112**、**ZCode CLI 0.18.0**、**MiniMax Code CLI 0.8.8**、**Qwen Code CLI 0.30.0**、**Miniforge3 / Conda 26.9.4**，以及 Bun、Node.js、Python、LibreOffice、PDF/OCR、字体、Chromium 和 FFmpeg。宿主机只需安装 Git 和 Docker（含 Compose）。

```bash
git clone --branch main --depth 1 https://github.com/hiforce/panda-force-free.git
cd panda-force-free
docker compose pull panda-force
docker compose up -d --no-build
docker compose logs panda-force
```

官方 Compose 默认将容器的 `/dev/shm` 共享内存上限设为 **8 GiB**，无需在会话中自行挂载。可在 `.env` 中覆盖 `PANDA_FORCE_SHM_SIZE`；直接使用 `docker run` 时请加上 `--shm-size=8g`。共享内存按实际使用消耗宿主机/容器内存，不会在启动时预分配 8 GiB。

打开 **http://localhost:8899** 创建管理员账号（密码至少 6 位，需包含大小写字母和数字；如提示输入安装验证码，可从容器启动日志查看），随后选择 **SQLite** 或 **配置 MySQL**。[安装与数据库选择指南 →](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md)

**体验 `develop` 分支**时，请先阅读[登录保护与应急恢复指南](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/security.md)，再连接模型。[测试版安装说明](./RELEASE_NOTES-zh.md#develop)使用独立的 Compose 项目和 `hiforceai/panda-force:develop` 镜像。

### 连接 Harness Runtime

在会话、助理或支持的创作设置中，统一按 **Harness Runtime → 模型 → 推理强度** 选择引擎。模型服务商登录与 PandaForce 管理员账号彼此独立。

**Codex**（镜像内置）：

```bash
docker compose exec -it panda-force codex login --device-auth
docker compose restart panda-force
```

**Grok Build**（镜像内置，可选配原生凭据自动续期服务）：

```bash
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml pull
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml up -d
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml \
  run --rm grok-auth grok --no-auto-update login --device-auth
```

完成后进入 **设置 → Harness Runtime** 检查连接（可按需点击 **hi** 发送一条小型实测消息），再挑选默认模型与推理强度。

| 引擎 | 镜像内置 | 配置入口 |
| --- | --- | --- |
| **Codex CLI**（`0.177.4`） | 是 | 上方容器内登录，或[宿主机共享模式](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md#使用宿主机已有-codex-use-codex-already-installed-on-the-host) |
| **Grok Build**（`1.0.112`） | 是 | [Grok 叠加配置与自动续期](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/harness-runtimes.md#启用-grok-build-与托管账户续期) |
| **ZCode CLI**（`0.18.0`） | 是 | [挂载 Provider JSON](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/harness-runtimes.md#zcode) |
| **MiniMax Code**（`0.8.8`） | 是 | [MiniMax Compose 配置](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/harness-runtimes.md#minimax-code) |
| **Qwen Code**（`0.30.0`） | 是 | [Qwen 接入指南](./deploy/harness/README.md#qwen-code) · [本地模型用量 FAQ](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/harness-runtimes.md#qwen-本地模型用量-faq-qwen-local-model-usage-faq) |
| **Claude Code / Antigravity** | 可选 | [宿主机与容器模式指南](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/harness-runtimes.md#选择宿主机模式或容器模式) |

应用状态、模型账号与工作区分别保存在独立的 Docker 命名卷中（`docker compose down` 会保留数据卷）。升级时请沿用原 Compose 项目名与卷名，远程访问请自行配置 HTTPS 入口。[存储与备份 →](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/storage.md) · [升级指南 →](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/updates.md)

## 认识你的 Bot

Bot 是拥有独立角色定位、人格、模型与任务队列的熊猫助理。你可以在 **助理** 中直接和它持续对话、配置 RSS/Atom 定时研究或 Gmail 草稿流程（可选推送到 Slack），也可以通过 HTTP API 接入你的业务系统。

1. 进入 **设置 → 助理管理**，创建 Bot 并设置稳定编号（例如 `catalog-panda`），选好模型、头像与工作规则。
2. 签发仅对该 Bot 生效、带有效期的 **API Key**，将只显示一次的密钥妥善存入凭据管理系统。
3. 从业务系统提交任务，在 **助理** 中查看执行队列、判断依据与待人工复核的事项。

![真实应用中的 Bot 配置与人格，使用虚构演示数据](./panda-docs/static/img/bot-usecase-config-zh-CN.webp)

### 快速调用示例

在仓库根目录运行（需安装 `curl` 与 `jq`，并提前设置 `BOT_KEY`）：

```bash
export PANDA_URL="http://localhost:8899"
export BOT_CODE="catalog-panda"
# 从凭据管理中注入 BOT_KEY，切勿提交到仓库。

TASK_ID=$(curl --fail-with-body --silent --show-error \
  "$PANDA_URL/api/v1/bots/$BOT_CODE/tasks" \
  -H "Authorization: Bearer $BOT_KEY" \
  -H "Idempotency-Key: ITEM-001-v1" \
  -H "Content-Type: application/json" \
  --data-binary @examples/bots/quickstart/task.zh-CN.json | jq -er '.task.id')

curl --fail-with-body --silent --show-error \
  "$PANDA_URL/api/v1/bots/$BOT_CODE/tasks/$TASK_ID" \
  -H "Authorization: Bearer $BOT_KEY"

# 不再需要时，取消排队或运行中的任务：
curl --fail-with-body --silent --show-error \
  "$PANDA_URL/api/v1/bots/$BOT_CODE/tasks/$TASK_ID/cancel" \
  -H "Authorization: Bearer $BOT_KEY" \
  -H "Content-Type: application/json" --data '{}'
```

新任务提交返回 `202`，支持通过 `Idempotency-Key` 幂等重试；回调仅执行调用方声明的动作，并严格受限于允许的目标域名。

- **[Bot API 快速接入 →](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/bot-api-quickstart.md)** — 管理接口、可运行请求示例、任务状态与取消规则。
- **[商品发布完整案例 →](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/bot-product-publishing.md)** — 多阶段人工复核与上架回执的端到端接入实践。
- **[助理对话与外部集成 →](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/bot-workspace.md)** — 持续聊天、RSS/Atom 排程、Gmail 草稿、Slack 投递与故障恢复。

## Panda CLI

通过 `panda` 命令在终端或 CI 中自动化操作项目、文档、技能、创作、助理任务、会话与发布：

```bash
docker compose exec panda-force panda --version
```

如需在本地工作站使用，请安装 [Panda CLI npm 安装包](https://raw.githubusercontent.com/hiforce/panda-force-free/panda-cli-v1.7.1/panda-docs/static/downloads/cli/hiforceai-panda-cli-1.7.1.tgz)，并在 **设置 → 访问授权** 中签发 CLI Key 进行连接。**[阅读 Panda CLI 使用指南 →](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/panda-cli.md)**

## 进阶配置与开发者文档

| 需求 | 入口 |
| --- | --- |
| **自有 S3 兼容存储保存原件** | [存储指南](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/storage.md#为创作原件配置-s3) — 将生成的图片与视频存入自有 S3，支持浏览器临时签名直链与回收站恢复。 |
| **复用宿主机已有的 Codex** | [共享模式安装](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md#使用宿主机已有-codex-use-codex-already-installed-on-the-host) — 挂载宿主机 Codex socket 及同路径工作区。 |
| **持久化项目目录** | [存储指南](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/storage.md) — 通过 `PANDA_FORCE_PROJECTS_ROOT` 指定根目录，并用 `PANDA_FORCE_ALLOW_EXTERNAL_DIRECTORIES=false` 限定浏览范围。 |
| **网站构建、文档预览与搜索** | 按需叠加 `docker-compose.documents.yml`、`docker-compose.previews.yml`、`docker-compose.search.yml`。 |
| **私有镜像仓库** | 覆盖镜像地址与拉取策略；需要独立凭据时配合 `docker-compose.documents.registry.yml` 使用。 |
| **自有 S3 兼容 CDN 加速静态资源** | [CDN 构建指南](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/cdn-build.md) — 将前端静态资源发布至自有 CDN，API 与认证仍保留在应用源站。 |
| **Kubernetes 或多实例集群** | [Kubernetes 模板](./panda-docs/docs/kubernetes.md) 与 [集群配置](./panda-docs/docs/cluster.md)（英文，普通安装无需 Kubernetes）。 |

### 自建 CI 与源码开发

普通 Docker 安装只需拉取上方完整应用镜像，无需单独运行基础镜像。如果你需要从源码构建或接入自建 CI，可使用公开的 [`Dockerfile.ci`](./Dockerfile.ci) 与配套的 Rocky Linux 9（`linux/amd64`）基础镜像对：

- **Build Base：** `hiforceai/panda-force-build-base:rocky9-20261214` — 预置编译工具链与锁定开发依赖。
- **Runtime Base：** `hiforceai/panda-force-runtime-base:rocky9-20261214` — 预置生产依赖、五种 Harness CLI、创作工具链与 Conda。

[基础镜像与 CI 配置指南 →](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/base-images.md#在自建-ci-中使用公开基础镜像-use-the-published-base-pair-in-your-own-ci) · [源码开发指南 →](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/building.md)

## 支持开发

[![Buy me a coffee](./panda-docs/static/img/buy-me-a-coffee.svg)](https://buymeacoffee.com/hiforce)

如果 PandaForce 对你有帮助，欢迎请 Rocky 喝杯咖啡。赞助完全自愿，不包含 SLA、优先支持或承诺的响应与修复期限。

## 许可证与致谢

本项目采用 [MIT 许可证](./LICENSE)，个人与商业使用、修改及 fork 均免费。服务器托管、模型接口、对象存储及外部平台费用由用户自行承担；项目尽力维护。[第三方声明](./THIRD_PARTY_NOTICES.md)。

PandaForce Free 衍生自 MIT 许可的 [lezi-fun/codex-webui](https://github.com/lezi-fun/codex-webui)，衷心感谢 lezi-fun 及所有上游贡献者。原始版权声明与 MIT 许可保留在 [LICENSE](./LICENSE) 和 [LICENSES/upstream-MIT.txt](./LICENSES/upstream-MIT.txt) 中。PandaForce 独立开发维护，上游署名不代表上游对本项目背书。
