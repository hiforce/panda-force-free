---
title: Panda CLI 使用指南
description: 安装 Panda CLI、配置项目授权与 CI 自动化，并查询所有公开命令。
---

# Panda CLI 使用指南

用终端或 CI 脚本操作 PandaForce。本指南适用于 **Panda CLI 1.7.0**，使用 HTTP 协议 1。CLI 通过注册的 API Key 连接你的 PandaForce 实例。开始自动化前，先确认本机 CLI 版本、实例支持的服务，以及 Key 能访问的项目和能力。

## 安装

| 方式 | 适用场景 | 操作 |
| --- | --- | --- |
| npm 安装包 | 工作站已安装 Node.js 22 或以上 | `npm install --global ./hiforceai-panda-cli-1.7.0.tgz` |
| 离线 ZIP | 在有 Node.js 22 或以上的机器独立运行 | 解压 `panda-cli-1.7.0.zip` 后运行 `node bin/panda.mjs --version` |
| Docker Compose | 使用运行中的 PandaForce 镜像内置的 CLI | `docker compose exec panda-force panda --version` |
| 配套源码 | 自行构建 npm 安装包与 ZIP | 在仓库根目录运行 `bun install --frozen-lockfile`，再运行 `bun run package:cli` |

[下载 Panda CLI 1.7.0 npm 安装包](https://raw.githubusercontent.com/hiforce/panda-force-free/panda-cli-v1.7.0/panda-docs/static/downloads/cli/hiforceai-panda-cli-1.7.0.tgz) · [SHA-256 校验值](https://raw.githubusercontent.com/hiforce/panda-force-free/panda-cli-v1.7.0/panda-docs/static/downloads/cli/hiforceai-panda-cli-1.7.0.tgz.sha256)。

也可以使用离线 ZIP，或从配套源码本地构建这两种安装包。构建结果写到 `dist/`。离线安装时先用 `panda-cli-1.7.0.zip.sha256` 校验 ZIP，解压后在目标目录运行 `sha256sum -c SHA256SUMS`。Windows 可用 `node .\bin\panda.mjs` 搭配相同参数。打包后的 CLI 可以独立运行，无需项目文件或额外的 npm 运行依赖。

```bash
panda --version
panda guide --json > panda-cli-commands.json
```

## 签发 Key 并配置连接

1. 登录 PandaForce，打开 **设置 → 访问授权**，注册类型为 **CLI** 的客户端并设置有效期。
2. 选择指定项目或账号所有可访问的项目，只授予工作流需要的操作权限。选择所有可访问的项目后，账号将来获准访问的新项目也能纳入范围。每次请求都检查项目成员权限和 CLI Key 的能力。
3. 把只显示一次的 API Key 保存到私有文件，通过标准输入配置 profile。把示例 URL 换成自己的实例地址。远程地址需要 HTTPS，本机回环地址可以用 HTTP。

```bash
panda auth setup --base-url https://panda.example.com \
  --profile work --api-key-stdin < "$HOME/.secrets/panda.key"
panda doctor --profile work --json
panda projects list --profile work --json
panda system capabilities --project PROJECT --profile work --json
```

将 `PROJECT` 换成列表返回的项目 ID。个人工作区参数 `personal` 适用于支持该范围的命令，Key 也需获准访问个人工作区。数据库状态等诊断还要求管理员权限。运行实例或依赖服务未配置时，即使 Key 有效，相关命令也可能不可用。

已有注册文件时，可以先运行 `panda register --file registration.json --profile work`，再运行 `panda auth login --api-key-stdin --profile work < "$HOME/.secrets/panda.key"`。用 `panda auth profiles --json` 查看本地配置，`panda auth use work` 选择交互默认配置，`panda auth status --profile work --json` 检查权限。切换实例或注册客户端 ID 时，请为它配置新的 profile。

## 配置 CI

脚本显式指定 `--profile`。注册信息保存在仓库之外的私有目录，默认是 `~/.panda-force/cli/`，也可以用 `PANDA_CLI_HOME` 指定。CI 运行器可读取已经保存的注册配置，并从 CI 密钥存储注入 `PANDA_API_KEY`。对于单独的 Bot 任务，可注入 `PANDA_ASSISTANT_API_KEY`，同时传 `--base-url` 和 `--assistant`。密钥不要写入命令参数、URL、日志或项目文件。

远程命令使用 `--json` 时，stdout 输出一条结果，通常包含 `data` 和服务端 `requestId`，错误写到 stderr。保存任务回执，按每项操作分配固定的操作 ID。如果命令支持幂等，重试同一操作时保留原 ID 与完整输入。`--timeout` 接受 1–60 秒，控制 CLI 等待请求的时间。已受理的任务会继续由服务端处理。

需要结构化对象的命令使用 `--input FILE`。文件包含完整参数对象，包括所需的 `project`、ID、版本字段和命令要求的 `payload`。这些业务参数统一写在文件里，`--profile` 和 `--json` 等全局选项仍写在命令行。上传、Bot 任务和包审核的输入文件按各自示例填写。

## 管理实例、技能和模板

```bash
panda system status --profile work --json
panda system runtimes list --profile work --json
panda system runtimes check --runtime RUNTIME --profile work --json
panda system storage status --profile work --json
panda system database status --profile work --json
panda skills list --project PROJECT --profile work --json
panda skills review --file skill.json --profile work --json
panda templates review --file template.json --profile work --json
```

运行实例列表读取缓存信息，`runtimes check` 探测已授权实例的连接。启用、停用实例和修改包都需要当前修订号。安装或更新前保留审核时的文件名和内容，将审核确认后的选择填入输入文件的 `approval` 对象。技能审批包括 `id`、`expectedRevision`、`reviewHash`、`selected` 和 `capabilities`。模板审批按审核结果填写选择。

```bash
panda skills install --file skill.json --input skill-approval.json --profile work --json
panda templates install --file template.json --input template-approval.json --profile work --json
panda skills export --id PACKAGE --source-version VERSION --sha256 DIGEST \
  --out ./skill-export.json --profile work --json
```

审核失效时，重新检查当前包和授权范围。导出使用准确的包 ID、版本与摘要。

## 管理助理并调用 Bot 任务

管理 profile 需要对应的助理管理或 Key 签发能力。Bot 任务使用单独签发的任务 Key。把 `--out` 指向私有目录中的新文件，CLI 会以私有权限写入只返回一次的密钥。

```bash
panda assistants list --profile work --json
panda assistants keys issue --id ASSISTANT --name automation --days 30 \
  --out "$HOME/.secrets/bot.key" --profile work --json
panda assistants auth setup --base-url https://panda.example.com --assistant BOT_CODE \
  --profile bot --api-key-stdin < "$HOME/.secrets/bot.key"
panda assistants tasks submit --input task.json --request-id ITEM-001-v1 --profile bot --json
panda assistants tasks wait --id TASK --seconds 20 --profile bot --json
panda assistants tasks result --id TASK --profile bot --json
```

将下面的内容保存为 `task.json`。

```json
{
  "externalTaskId": "ITEM-001",
  "instructions": "用三句话总结材料",
  "input": { "text": "示例材料", "images": [] }
}
```

保存回执中的任务 ID，用于查询、读取结果或取消。提交结果不确定时，用原请求 ID 和相同输入恢复。回调结果不确定时先查任务状态和外部回执。若签发中断，用 `assistants keys list` 核对并撤销未保存的 Key，再重新签发。业务系统也可参考 [Bot API 接入指南](./bot-api-quickstart.md)。

## 管理项目、文档和工作区文件

```bash
panda projects read --project PROJECT --profile work --json
panda projects members list --project PROJECT --profile work --json
panda spaces list --project PROJECT --profile work --json
panda documents list --project PROJECT --profile work --json
panda documents create --input create-document.json --profile work --json
```

将下面的内容保存为 `create-document.json`。

```json
{
  "project": "PROJECT",
  "requestId": "OPERATION_UUID",
  "payload": { "title": "示例文档", "locale": "zh-CN", "treeVersion": 0 }
}
```

已有项目要先从 `documents list` 获取当前文档树版本。用 `documents update` 更新时，在 `payload` 中提供草稿的 `version`、`baseRevisionId` 和 `working`。富文本文档提供完整的 `working.body`。下面是一个正文示例。

```json
{
  "schema": 1,
  "format": "richtext",
  "document": {
    "type": "doc",
    "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "示例正文" }] }]
  }
}
```

用 `documents save` 保存时，将更新后的草稿版本与起始文档修订 ID 分别填入 `payload.draftVersion` 和 `payload.revisionId`。创建、更新和保存分别使用自己的操作 UUID。版本冲突时重新读取、合并当前改动，再提交新操作。修改项目和关联会话使用项目目录修订号，调整项目成员使用成员列表返回的独立修订号。

```bash
panda documents read --project PROJECT --id DOCUMENT --profile work --json
panda documents export --project PROJECT --id DOCUMENT \
  --source-version REVISION_UUID --format markdown --profile work --json
panda sources ingest --project PROJECT --file ./report.html --input metadata.json --profile work --json
panda workspace files read --project PROJECT --path README.md --format metadata --profile work --json
panda workspace files download --project PROJECT --path README.md --sha256 DIGEST \
  --out ./README.saved.md --profile work --json
```

导入本地 HTML 时，元数据包含 `id`（`c-` 加 UUID）、`operationId`（UUID）、`kind`（`web`）、`title` 和 `locale`。导入已保存的材料时使用准确的材料 ID 和版本。通过已配置的来源连接导入时提供连接版本、相对路径和 SHA-256。下载使用新路径，并核对收到的字节数与摘要。

## 搜索、知识与记忆

```bash
panda search status --project PROJECT --profile work --json
panda search query --project PROJECT --query "存储重试" --mode text --profile work --json
panda knowledge records read --project PROJECT --id RECORD --profile work --json
panda knowledge rules list --project PROJECT --profile work --json
panda memory graph --project PROJECT --profile work --json
panda memory preferences read --project PROJECT --profile work --json
```

语义或混合搜索需要配置向量来源，并同时授予 `search:read` 与 `knowledge:records:read`。已审核知识记录和个人知识任务使用不同的 ID。用 `knowledge list`、`knowledge read` 和 `knowledge status` 查自己的任务。更新已有知识时，如果返回 `previous.reviewRequired`，用 `knowledge previous` 翻页比对已保存内容，批准时带回完整的 `previous.state` 和当前审核修订号。更新记忆策略时提供当前修订号，并确认目标是项目、会话还是个人。

有分页的命令使用返回的 `nextCursor` 或 `nextOffset` 继续查同一组筛选条件。`sources list` 翻页时带上前次返回的 `head`，来源发生变更时从第一页重查。

## 发起创作、等待任务和下载成果

```bash
panda creations options --project PROJECT --profile work --json
panda creations start --input creation.json --profile work --json
panda jobs wait --project PROJECT --kind creation --id JOB --seconds 20 --profile work --json
panda jobs artifacts --project PROJECT --kind creation --id JOB --profile work --json
panda artifacts download --project PROJECT --id ASSET --version VERSION \
  --out ./result.pdf --profile work --json
```

先读创作选项和当前文档树，确认运行配置、输出类型、语言及父项。启动参数的 `payload` 包含提示词、配置 ID、文档树版本和选择项。需要补充时，用 `creations read` 查问题 ID，再用 `creations answer`。等待返回后先检查状态和 `waitTimedOut`，任务可能仍在运行。通用任务命令也支持 `--kind knowledge`，需要相应知识任务的读取权限。

## 继续会话与切换 Harness

```bash
panda sessions list --project PROJECT --profile work --json
panda sessions create --project PROJECT --runtime RUNTIME --request-id OPERATION_UUID --profile work --json
panda sessions send --input turn.json --profile work --json
panda sessions watch --project PROJECT --id SESSION --seconds 20 --profile work --json
panda sessions steer --input supplement.json --profile work --json
panda sessions switch --project PROJECT --id SESSION --runtime TARGET --revision REVISION --profile work --json
```

`turn.json` 包含 `project`、会话引用 `id`、`requestId` 和含有 `text` 的 `payload`。插话时另传活跃轮回执中的 `turn`，并给补充消息自己的请求 ID。当前运行实例报告 `canSteer` 后再插话。观察结果时使用返回的 `after` 续读，按消息 ID 更新已有记录。切换前等待活跃轮完成，再使用当前会话修订号。插话和切换还取决于引擎所支持的能力和原工作目录。

## 构建与发布

```bash
panda builds start --input build.json --profile work --json
panda builds read --project PROJECT --id BUILD --profile work --json
panda builds logs --project PROJECT --id BUILD --profile work --json
panda publish targets list --project PROJECT --profile work --json
panda publish website prepare --input website-plan.json --profile work --json
panda publish website commit --project PROJECT --id PLAN --fingerprint REVIEWED_HASH --profile work --json
panda publish website status --project PROJECT --id PLAN --profile work --json
```

开始构建时固定文档空间与 `spaceVersion`。确认发布计划与目标后，再用原计划的摘要提交。X Thread 沿用 X Post，X Article 分别准备和提交草稿与正式发布计划。提交到 X 时，输入中需要显式确认平台资格与费用。发布结果不确定时先查询状态，再用对应的 reconcile 命令核对。X 的恢复流程先用 `inspect` 获取证据，核实后再通过 `adopt` 采纳已存在的结果。

## 接入 Codex 或 Claude Code

```bash
panda integrations install --target codex --directory "$HOME/.agents/skills" --profile work
panda integrations install --target claude --directory "$HOME/.claude/skills" --profile work
panda integrations inspect --target codex --directory "$HOME/.agents/skills" --profile work
panda mcp serve --profile work
```

安装技能时明确指定客户端的技能目录。技能文件包含使用说明与命令规则，注册信息和密钥保存在 profile 中。MCP 客户端通过 stdio 启动最后一条命令，stdout 专用于 MCP 协议帧。更新技能前先检查已安装文件，卸载原版后再装新版。手动改过的文件会保留以便核对。

## 处理错误和恢复操作

| 退出码 | 含义 | 如何处理 |
| --- | --- | --- |
| 0 | 命令执行成功 | 异步任务需继续核对回执状态。 |
| 1 | 实例、依赖或传输不可用 | 运行 `panda doctor`。写入结果不确定时先查原操作。 |
| 2 | 输入有误、命令或资源 ID 不可用 | 用 `panda guide --json` 核对版本、资源 ID 与参数类型。 |
| 3 | 需要认证 | 检查 profile、Key 有效期和撤销状态。 |
| 4 | 权限不足 | 核对项目成员权限、客户端能力和管理员要求。 |
| 5 | 版本、审核或索引发生变化 | 先获取当前版本、回执或结果集。 |
| 6 | 超过大小、频率或并发限制 | 按命令限制调整请求并退避。 |
| 7 | 配置不完整或功能没就绪 | 检查依赖服务或索引状态。 |

`panda auth logout` 删除本地保存的凭据。密钥泄漏时，在 PandaForce 撤销后配置新的 profile。账号被撤销项目权限后，相关 CLI Key 也会失去该项目访问能力。

## 命令速查

本节按 Panda CLI 1.7.0 的公开命令定义生成，共 157 条。表中列出基本调用形式和注册权限。运行 `panda guide --json` 查看完整参数类型和 JSON Schema。命令说明使用注册表中的原文。

助理任务调用使用对应 Bot 的任务 Key。标有 `—` 的命令没有独立的 CLI 能力项，仍须满足相关的登录或本地文件要求。

### 客户端与系统管理

| 命令 | CLI 能力标识 | 用途 |
| --- | --- | --- |
| `panda system status` | — | Read this PandaForce instance's version, readiness and available CLI services. |
| `panda system capabilities` | — | Inspect registered command availability for this key, optionally within a project. 可选参数 `--project`. |
| `panda system runtimes list` | `runtimes:read` | List visible runtimes and their cached capabilities without contacting model providers. |
| `panda system runtimes check --runtime VALUE` | `runtimes:check` | Probe an authorized runtime connection and discover its protocol capabilities. |
| `panda system storage status` | `system:read` | Inspect original storage configuration without paths or credentials. |
| `panda system database status` | `system:read` | Read database backend readiness and migration phase. |
| `panda system users list` | `system:read` | List installation users, roles and access status. |
| `panda system clients list` | `clients:read` | List owned registered client metadata and expiry. 可选参数 `--offset`. |
| `panda system clients revoke --client VALUE --request-id VALUE` | `clients:write` | Revoke another registered client owned by this account. |
| `panda system runtimes enable --runtime VALUE --revision VALUE` | `runtimes:write` | Enable an existing runtime at the expected revision. |
| `panda system runtimes disable --runtime VALUE --revision VALUE` | `runtimes:write` | Disable new work on an existing non-default runtime. |
| `panda system users invite --input FILE` | `users:write` | Queue a member invitation using configured account mail. 输入字段 `requestId`, `payload`. |
| `panda media list` | `media:read` | List executor presets, connections and named credentials. |
| `panda media connect --id VALUE --revision VALUE --preset VALUE` | `media:connect` | Test and save an executor using a named credential or a key from standard input. 可选参数 `--model`, `--name`, `--base-url`, `--api-key-stdin`, `--credential-id`. |
| `panda media credentials save --id VALUE --revision VALUE --target VALUE --name VALUE` | `media:connect` | Create or update a named executor credential. Pass a new provider key through standard input. 可选参数 `--base-url`, `--api-key-stdin`. |
| `panda media credentials remove --id VALUE --revision VALUE` | `media:connect` | Remove a named executor credential and revoke access through its references. |
| `panda media remove --id VALUE --revision VALUE` | `media:connect` | Remove an owned executor connection at its expected revision. |
| `panda media cli list` | `media:admin` | List the CLI packages prepared by the media worker. |
| `panda media cli instructions --id VALUE --revision VALUE` | `media:admin` | Read the reviewed installation and usage instructions for a CLI package. |
| `panda media cli register --id VALUE --revision VALUE --fingerprint VALUE` | `media:admin` | Verify and register the exact reviewed package on the media worker. |
| `panda register --file FILE` | — | Register a saved Panda client. |
| `panda auth setup --base-url URL --api-key-stdin` | — | Verify a Panda server and save the scoped client profile. |
| `panda auth login --api-key-stdin` | — | Read the API key from standard input. |
| `panda auth status` | — | Check current client access. |
| `panda auth profiles [--offset NUMBER]` | — | List saved CLI profiles. |
| `panda auth use PROFILE` | — | Select a saved CLI profile. |
| `panda auth logout` | — | Remove the saved local credential. |
| `panda doctor` | — | Check connectivity and access. |
| `panda mcp serve` | — | Serve the registered tools over MCP stdio. |
| `panda integrations install --target codex\|claude --directory DIR` | — | Manage the Panda skill files. |
| `panda integrations inspect --target codex\|claude --directory DIR` | — | Manage the Panda skill files. |
| `panda integrations uninstall --target codex\|claude --directory DIR` | — | Manage the Panda skill files. |
| `panda help` | — | List commands. |
| `panda guide [--format html]` | — | Print command schemas or the canonical HTML manual. |
| `panda version` | — | Show the CLI and protocol versions. |

### 技能与模板

| 命令 | CLI 能力标识 | 用途 |
| --- | --- | --- |
| `panda skills list --project VALUE` | `skills:read` | List usable skills in an authorized project or personal space. 可选参数 `--query`, `--cursor`. |
| `panda skills read --project VALUE --id VALUE` | `skills:read` | Read one catalog skill and its installed instructions by exact catalog ID. 可选参数 `--source-version`. |
| `panda skills activate --id VALUE --source-version VALUE --request-id VALUE --revision VALUE` | `skills:write` | Activate a reviewed installed skill bundle version. |
| `panda skills deactivate --id VALUE --source-version VALUE --request-id VALUE --revision VALUE` | `skills:write` | Disable exports for the current installed skill version. |
| `panda skills remove --id VALUE --source-version VALUE --request-id VALUE --revision VALUE` | `skills:write` | Remove a reviewed installed skill bundle version. |
| `panda templates list --project VALUE` | `templates:read` | List available templates in an authorized scope. 可选参数 `--query`, `--type`, `--cursor`. |
| `panda templates read --project VALUE --id VALUE` | `templates:read` | Read one available template by exact catalog ID. 可选参数 `--source-version`. |
| `panda skills export --id PACKAGE --source-version VERSION --sha256 DIGEST --out FILE` | `skills:read` | Export an exact installed skill bundle. |
| `panda templates export --id TEMPLATE --source-version VERSION --sha256 DIGEST --out FILE` | `templates:read` | Export an exact portable template. |
| `panda skills review --file PACKAGE [--input SELECTION]` | `skills:review` | Review the digest and selected exports of a skill bundle. |
| `panda skills install --file PACKAGE --input APPROVAL` | `skills:write` | Install a reviewed skill bundle. |
| `panda skills update --file PACKAGE --input APPROVAL` | `skills:write` | Install a reviewed new immutable bundle version. |
| `panda templates review --file PACKAGE [--input SELECTION]` | `templates:review` | Review a portable template package. |
| `panda templates install --file PACKAGE --input APPROVAL` | `templates:write` | Install a reviewed portable template package. |

### 助理管理与使用

| 命令 | CLI 能力标识 | 用途 |
| --- | --- | --- |
| `panda assistants list` | `assistants:read` | List assistant configurations owned by this account. 可选参数 `--offset`. |
| `panda assistants read --id VALUE` | `assistants:read` | Read an owned assistant's configuration and permitted callback hosts. |
| `panda assistants keys list --id VALUE` | `assistants:keys:read` | Read owned key metadata for one assistant. |
| `panda assistants create --input FILE` | `assistants:write` | Create an assistant with a unique stable code. 输入字段 `payload`. |
| `panda assistants update --input FILE` | `assistants:write` | Update an assistant's reviewed configuration revision. 输入字段 `id`, `revision`, `payload`. |
| `panda assistants enable --id VALUE --revision VALUE` | `assistants:write` | Allow an installed assistant to accept new tasks. |
| `panda assistants disable --id VALUE --revision VALUE` | `assistants:write` | Keep existing assistant tasks and reject new submissions. |
| `panda assistants keys issue --id VALUE --name VALUE --days VALUE --out FILE` | `assistants:keys:write` | Issue a new scoped task key for one assistant. |
| `panda assistants keys revoke --id VALUE --key VALUE` | `assistants:keys:write` | Revoke a task key scoped to exactly one assistant. |
| `panda assistants auth setup --base-url URL --assistant CODE --api-key-stdin` | — | Save a private Bot task profile. |
| `panda assistants tasks submit --input FILE --request-id ID` | — | Submit an assistant task with a stable request ID. |
| `panda assistants tasks status --id TASK` | — | Read assistant task execution and callback status. |
| `panda assistants tasks result --id TASK` | — | Read the assistant's task decision and result. |
| `panda assistants tasks wait --id TASK [--seconds NUMBER]` | — | Wait for an assistant task to settle or need input. |
| `panda assistants tasks cancel --id TASK` | — | Cancel an assistant task by ID. |

### 项目与工作区文件

| 命令 | CLI 能力标识 | 用途 |
| --- | --- | --- |
| `panda projects list` | — | List projects accessible to this key and the authenticated account. 可选参数 `--offset`. |
| `panda projects read --project VALUE` | — | Read an authorized project's metadata and your role. |
| `panda projects members list --project VALUE` | `projects:members:read` | List the project's currently authorized members and revision. |
| `panda projects create --input FILE` | `projects:write` | Create a project and provision its existing workspace. 输入字段 `requestId`, `revision`, `payload`. |
| `panda projects update --input FILE` | `projects:write` | Update a project's metadata against the catalog revision. 输入字段 `project`, `revision`, `payload`. |
| `panda projects members grant --project VALUE --member VALUE --role VALUE --revision VALUE` | `projects:write` | Grant a member the specified project role. |
| `panda projects members revoke --project VALUE --member VALUE --revision VALUE` | `projects:write` | Block the selected member's access to this project. |
| `panda projects sessions attach --project VALUE --id VALUE --revision VALUE` | `projects:write` | Associate an authorized session and capture its current memory boundary. |
| `panda projects sessions detach --project VALUE --id VALUE --revision VALUE` | `projects:write` | Detach a session without deleting its history. |
| `panda workspace files list --project VALUE` | `workspace:read` | List visible-relative paths under the authorized project workspace. 可选参数 `--path`. |
| `panda workspace files read --project VALUE --path VALUE` | `workspace:read` | Read a bounded UTF-8 file and its integrity digest. 可选参数 `--sha256`, `--format`. |
| `panda workspace files download --project PROJECT --path FILE --sha256 DIGEST --out FILE` | `workspace:read` | Download a verified project workspace file. |

### 文档、来源和材料

| 命令 | CLI 能力标识 | 用途 |
| --- | --- | --- |
| `panda sources ingest --input FILE` | `assets:write` | Import a saved original or a verified file from an existing source connection. 输入字段 `project`, `id`, `requestId`, `payload`. |
| `panda sources connections list --project VALUE` | `content:read` | List configured external document sources in a project. |
| `panda sources connections read --project VALUE --id VALUE` | `content:read` | Read an external document source without its host path or credentials. |
| `panda documents create --input FILE` | `documents:write` | Create a document in a project's document library with a stable request ID. 输入字段 `project`, `requestId`, `payload`, `space`（可选）. |
| `panda documents update --input FILE` | `documents:write` | Update the working draft using its checked version. 输入字段 `project`, `id`, `requestId`, `payload`. |
| `panda documents save --input FILE` | `documents:write` | Save an exact working draft as an immutable revision. 输入字段 `project`, `id`, `requestId`, `payload`. |
| `panda documents export --project VALUE --id VALUE --source-version VALUE --format VALUE` | `content:read` | Export a saved revision as Markdown or rich document JSON. |
| `panda assets list --project VALUE` | `content:read` | List saved assets and their versions in an authorized scope. 可选参数 `--cursor`, `--type`. |
| `panda assets read --project VALUE --id VALUE` | `content:read` | Read saved asset metadata by ID without opening the original. 可选参数 `--source-version`. |
| `panda sources list --project VALUE` | `content:read` | List saved document, web or slide originals with explicit kinds and a pagination head. 可选参数 `--content-kinds`, `--search`, `--offset`, `--head`. |
| `panda sources read --project VALUE --id VALUE` | `content:read` | Read verified saved-original text and sections, optionally pinned to an exact version. 可选参数 `--content-kinds`, `--source-version`. |
| `panda spaces list --project VALUE` | `content:read` | List document spaces available in an authorized project. |
| `panda documents list --project VALUE` | `content:read` | List saved documents in one authorized space. 可选参数 `--space`, `--search`, `--offset`. |
| `panda documents read --project VALUE --id VALUE` | `content:read` | Read a saved document and its exact version. |
| `panda assets upload --project PROJECT --file FILE --input METADATA` | `assets:write` | Save a versioned original asset. |

### 搜索、知识与记忆

| 命令 | CLI 能力标识 | 用途 |
| --- | --- | --- |
| `panda knowledge rules list --project VALUE` | `knowledge:read` | List the currently selected knowledge policy for this project. |
| `panda knowledge rules read --project VALUE --id VALUE` | `knowledge:read` | Read the configured knowledge policy and its revision. |
| `panda knowledge rules create --input FILE` | `knowledge:rules:write` | Create the first policy revision in the current project scope. 输入字段 `project`, `payload`. |
| `panda knowledge rules update --input FILE` | `knowledge:rules:write` | Update an existing knowledge policy and preserve task history. 输入字段 `project`, `id`, `revision`, `payload`. |
| `panda memory read --project VALUE --id VALUE` | `memory:read` | Read one authorized project memory and its saved evidence references. |
| `panda memory graph --project VALUE` | `memory:read` | Read the saved evidence graph without scheduling memory work. 可选参数 `--topic`, `--plate`, `--focus`. |
| `panda memory preferences read --project VALUE` | `memory:read` | Read project or session writing and recall policy, or the personal memory language. 可选参数 `--id`. |
| `panda memory preferences update --input FILE` | `memory:preferences:write` | Change memory preferences through the existing revision-checked project policy. 输入字段 `project`, `revision`, `payload`, `id`（可选）. |
| `panda memory search --project VALUE` | `memory:read` | Read authorized project memory entries with an optional text query. 可选参数 `--query`, `--offset`. |
| `panda memory status --project VALUE --id VALUE` | `memory:read` | Read the memory organization status for an owned project conversation. |
| `panda memory organize --project VALUE --id VALUE --days VALUE --request-id VALUE` | `memory:organize` | Queue an explicit seven- or thirty-day organization task for an owned project conversation. |
| `panda search status --project VALUE` | `search:read` | Read index readiness without running a search, creating an index or calling an embedding service. |
| `panda search query --project VALUE --query VALUE` | `search:read` / `knowledge:records:read` | Search saved documents by text, or approved knowledge with explicit semantic or hybrid mode. 可选参数 `--mode`, `--cursor`. |
| `panda knowledge records read --project VALUE --id VALUE` | `knowledge:records:read` | Read approved project knowledge and its source evidence, without exposing private task state. |
| `panda knowledge list --project VALUE` | `knowledge:read` | List a page of your knowledge tasks in one authorized space. 可选参数 `--cursor`. |
| `panda knowledge status --project VALUE --id VALUE` | `knowledge:read` | Read task progress without loading its source bodies. |
| `panda knowledge read --project VALUE --id VALUE` | `knowledge:read` | Read your private knowledge task, draft, questions and outcome using its task ID. |
| `panda knowledge create --project VALUE --id VALUE --ids VALUE --purpose VALUE` | `knowledge:write` | Create a reviewable knowledge task using a stable operation ID. 可选参数 `--content-kinds`. |
| `panda knowledge answer --input FILE` | `knowledge:write` | Answer pending knowledge questions. 输入字段 `project`, `id`, `answers`. |
| `panda knowledge edit --input FILE` | `knowledge:write` | Edit a draft with its expected revision. 输入字段 `project`, `id`, `revision`, `draft`. |
| `panda knowledge approve --project VALUE --id VALUE --revision VALUE` | `knowledge:approve` | Approve the exact draft revision and save it to files and Git. 可选参数 `--previous-state`. |
| `panda knowledge previous --project VALUE --id VALUE` | `knowledge:read` | Read the saved knowledge snapshot captured by one of your private tasks. 可选参数 `--offset`. |
| `panda knowledge cancel --project VALUE --id VALUE` | `knowledge:write` | Cancel a knowledge task. |
| `panda knowledge retry --project VALUE --id VALUE` | `knowledge:write` | Retry a failed knowledge task without duplicating its operation. |

### 创作与任务

| 命令 | CLI 能力标识 | 用途 |
| --- | --- | --- |
| `panda creations options --project VALUE` | `creations:read` | Read the configured creation types, skills, and runtime choices. |
| `panda creations list --project VALUE` | `creations:read` | List recent creation tasks in one authorized scope. 可选参数 `--state`, `--type`. |
| `panda creations read --project VALUE --id VALUE` | `creations:read` | Read a creation task, its outstanding questions, and saved results. |
| `panda creations start --input FILE` | `creations:run` | Start a creation task with reviewed inputs and a stable request ID. 输入字段 `project`, `requestId`, `payload`. |
| `panda creations answer --input FILE` | `creations:run` | Answer a pending question on a creation task. 输入字段 `project`, `id`, `questionId`, `payload`. |
| `panda creations follow-up --input FILE` | `creations:run` | Continue an existing creation as a new task with a stable request ID. 输入字段 `project`, `id`, `requestId`, `payload`. |
| `panda creations cancel --project VALUE --id VALUE` | `creations:cancel` | Cancel a creation task and retain its history. |
| `panda creations retry --project VALUE --id VALUE --request-id VALUE` | `creations:run` | Retry a recoverable creation task using a stable request ID. |
| `panda jobs list --project VALUE --kind VALUE` | `jobs:read` | List creation or knowledge jobs with current project and domain access. 可选参数 `--state`, `--cursor`. |
| `panda jobs status --project VALUE --kind VALUE --id VALUE` | `jobs:read` | Read the state and required action of a creation or knowledge job. |
| `panda jobs wait --project VALUE --kind VALUE --id VALUE` | `jobs:read` | Wait up to 25 seconds for a job to settle or require action. 可选参数 `--seconds`. |
| `panda jobs artifacts --project VALUE --kind VALUE --id VALUE` | `jobs:read` | List the authorized saved result of one job. |
| `panda artifacts download --project PROJECT --id ASSET --version VERSION --out FILE` | `content:read` | Download and verify a saved asset. |

### 会话

| 命令 | CLI 能力标识 | 用途 |
| --- | --- | --- |
| `panda sessions list --project VALUE` | `sessions:read` | List sessions in an authorized project or personal scope. 可选参数 `--cursor`. |
| `panda sessions read --project VALUE --id VALUE` | `sessions:read` | Read visible session state by ID. |
| `panda sessions messages --project VALUE --id VALUE` | `sessions:read` | Read a page of visible session messages. 可选参数 `--cursor`. |
| `panda sessions create --project VALUE --runtime VALUE --request-id VALUE` | `sessions:write` | Create an owned session using the selected Harness runtime. 可选参数 `--input FILE` (`payload`). |
| `panda sessions send --input FILE` | `sessions:write` | Submit a turn to the existing conversation through its Harness. 输入字段 `project`, `id`, `requestId`, `payload`. |
| `panda sessions watch --project VALUE --id VALUE` | `sessions:read` | Resume observing session output from the last revision. 可选参数 `--after`, `--seconds`. |
| `panda sessions steer --input FILE` | `sessions:write` | Deliver a supplement to the expected active turn. 输入字段 `project`, `id`, `turn`, `requestId`, `payload`. |
| `panda sessions cancel --project VALUE --id VALUE --turn VALUE` | `sessions:write` | Cancel this conversation's expected active turn. |
| `panda sessions switch --project VALUE --id VALUE --runtime VALUE --revision VALUE` | `sessions:write` | Switch the existing session to a configured runtime at the expected revision. |

### 构建与发布

| 命令 | CLI 能力标识 | 用途 |
| --- | --- | --- |
| `panda builds list --project VALUE --space VALUE` | `builds:read` | List builds associated with a project document space. |
| `panda builds read --project VALUE --id VALUE` | `builds:read` | Read saved build progress and artifact availability. |
| `panda builds start --input FILE` | `builds:write` | Start a build of a pinned document space revision. 输入字段 `project`, `space`, `requestId`, `payload`. |
| `panda builds logs --project VALUE --id VALUE` | `builds:read` | Read the bounded log of a site build. |
| `panda builds cancel --project VALUE --id VALUE` | `builds:write` | Cancel a project site build and preserve its receipt. |
| `panda publish website prepare --input FILE` | `publishing:prepare` | Prepare an exact website build and destination for review. 输入字段 `project`, `requestId`, `payload`. |
| `panda publish website commit --project VALUE --id VALUE --fingerprint VALUE` | `publishing:write` | Commit a reviewed website plan by its fingerprint. |
| `panda publish website reconcile --project VALUE --id VALUE` | `publishing:write` | Reconcile the existing website publication with the recorded destination. |
| `panda publish x-post prepare --input FILE` | `publishing:prepare` | Prepare an authorized post or thread from a saved variant. 输入字段 `project`, `requestId`, `payload`. |
| `panda publish x-post submit --input FILE` | `publishing:write` | Submit an exact reviewed X Post plan. 输入字段 `project`, `id`, `fingerprint`, `payload`. |
| `panda publish x-article draft --input FILE` | `publishing:prepare` | Prepare an authorized X Article draft from a saved variant. 输入字段 `project`, `requestId`, `payload`. |
| `panda publish x-article prepare --project VALUE --id VALUE --request-id VALUE` | `publishing:prepare` | Prepare publication for a successfully verified article draft. |
| `panda publish x-article submit-draft --input FILE` | `publishing:write` | Submit the reviewed plan to create an X Article draft. 输入字段 `project`, `id`, `fingerprint`, `payload`. |
| `panda publish x-article submit --input FILE` | `publishing:write` | Submit a reviewed X Article for publication. 输入字段 `project`, `id`, `fingerprint`, `payload`. |
| `panda publish x-post reconcile --input FILE` | `publishing:write` | Inspect an uncertain X Post result or adopt verified evidence. 输入字段 `project`, `id`, `fingerprint`, `payload`. |
| `panda publish x-article reconcile --input FILE` | `publishing:write` | Recover an uncertain X Article draft or publish receipt. 输入字段 `project`, `id`, `fingerprint`, `payload`, `stage`（可选）. |
| `panda publish targets list --project VALUE` | `publishing:read` | List authorized website and X targets without exposing credentials. |
| `panda publish website status --project VALUE --id VALUE` | `publishing:read` | Read website publication status and its public release receipt. |
| `panda publish x-post status --project VALUE --id VALUE` | `publishing:read` | Read an X Post or thread publication status. |
| `panda publish x-article status --project VALUE --id VALUE` | `publishing:read` | Read X Article draft or publish status. 可选参数 `--stage`. |
