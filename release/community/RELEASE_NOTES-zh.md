# PandaForce 版本说明

[English](./RELEASE_NOTES.md) · [完整版本历史与打包说明](./panda-docs/docs/releases.md)

## 开发预览版

可使用开发镜像在独立环境中验证改动，再升级正式环境。

[登录保护与应急恢复指南](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/security.md)

以下命令使用独立端口和新数据卷体验滚动更新的测试镜像。请勿接入生产数据或凭据。默认安装仍使用稳定版。

### Develop

```bash
git clone --branch develop --depth 1 https://github.com/hiforce/panda-force-free.git panda-force-preview
cd panda-force-preview
export COMPOSE_PROJECT_NAME=panda-force-preview PANDA_FORCE_PORT=8900
export PANDA_FORCE_IMAGE=hiforceai/panda-force:develop
docker compose pull panda-force
docker compose up -d --no-build panda-force
```

打开 [http://localhost:8900](http://localhost:8900)。

## v0.2.34

为会话开启项目记忆时，现在可以选择是否补录此前已完成的对话。

本版还改进了图片预览，减少重复的会话历史请求，优化重新打开会话时的运行实例和模型显示。通用 AI 内核提供独立的浏览器和服务端入口。

## v0.2.33

助理快捷入口现在缩进显示在「助理」下方，直接打开创作页也能看到对齐的头像和名称。 助理首页加载时保留页头和列表布局，支持键盘导航与失败重试。

## v0.2.32

项目会话现在可以跨 Harness 检索记忆，Antigravity 和 Codex 等运行实例共用同一套查询规则。

按主题或别名查找记忆、核对来源，无需另配 CLI 密钥。原生工具不可用时，会话可请求 PandaForce 代查。独立助理不自动继承项目访问权。本版同时优化工作台加载、会话标题、移动端进度展示、多副本消息投递和 Antigravity 会话权限。

助理页面独立加载，首次下载中断后会自动重试。

打开助理首页时，页面脚本与助理列表并行加载。切换页面后，迟到的响应不会覆盖当前页面。连续两次下载失败时，可以手动重试。

## v0.2.31

视觉技能会跟随创作类型调整。选择图片直接出图，选择文档保存可编辑的策划方案，选择视频将分镜交给视频生成工具。

PandaForce 自动识别可用的生图工具，将生成的原图保存到「我的作品」。Antigravity 原生生图可用时默认使用，也可手动切换其他执行器。服务明确因繁忙拒绝请求时自动重试，含首次请求最多三次。

## v0.2.30

SSH 仓库默认复用本地密钥，不再自动创建额外凭证。Antigravity CLI 支持按需安装。

更新 Codex CLI 至 0.180.0、Grok Build 至 1.0.116、ZCode CLI 至 0.18.4、MiniMax Code 至 0.9.2。Qwen Code 保持 0.30.0。使用 Compose 构建自用镜像时默认预装 Antigravity CLI 1.6.3。

## v0.2.29

空闲会话降低刷新频率。切换到其他页面或将浏览器标签页放到后台时，暂停会话历史检查，返回后恢复同步。

原生会话历史没有变化时，浏览器沿用已加载的消息和分页位置。托管会话合并并发读取，会话预览中也不再显示自动附加的工作区说明。

## v0.2.28

主题视图按需加载当前分支。在**项目 → 记忆 → 主题 → 整理记忆**中可开启自动整理。系统直接合并完全重复的普通记忆，互补信息经模型二次复核后再合并。冲突和重要变更留待确认，其他记忆继续整理。每批变更均保留来源，支持撤销。

Panda CLI 1.8.2 支持检查、审核、撤销和重建索引。可用 `panda memory cleanup status --project PROJECT --json` 查看状态。会话列表按页面需要刷新，通知中心关闭时降低刷新频率。

## v0.2.27

新会话会加载动态生成的 memory.md 核心记忆。Codex 可主动查找关联主题，根据最近记录的状态回答追问。管理员会话读取记忆时可继续使用宿主机运行环境。修复了回复完成后仍显示“思考中”和耗时偏长的问题。

## v0.2.26

Rocky Linux 镜像内置 Codex 0.177.4、Grok Build 1.0.112、ZCode 0.18.0、MiniMax Code 0.8.8 和 Qwen Code 0.30.0。管理员可在安全中心管理 Git 端口。项目记忆改进了长回复、附件描述中的事实提取和短标识符检索。

## v0.2.25

项目记忆由配置的模型判断哪些事件、照片和用户确认值得保留。整理失败时系统会重试，不再把提问原文直接存为记忆。升级后已有记忆会保留，可按需检查和清理。

## v0.2.24

在项目会话中核对 SSH 命令和目标主机，逐条确认后执行。管理员可以为当前项目授权自己保存的主机，也可随时撤销。

项目记忆默认仅采用用户消息。开启 AI 重要总结后，可从最终回复提取带出处的结论。近期信息和用户明确确认的事实获得更高的检索权重。同一属性的新 AI 结论可以替换旧结论，并保留历史版本。

## v0.2.23

项目页面可以管理 Git 仓库，支持先保存地址、立即下载，以及在工作区干净时快进拉取。管理员可以复用 HTTPS 凭证或 SSH 密钥，并核对 Git 服务器指纹。费用控制会在模型请求发出前预留预算，并按项目和 Bot 记录用量。

此版本新增登录限流、设备管理、通行密钥、验证器、一次性备用码、登录提醒与管理员恢复。安全中心可管理访问与消费。完全访问会话复用当前浏览器的验证记录，需要重新验证时会显示原因和核对编号。连接器与存储操作按已安装提供方声明的能力执行。

## v0.2.22

修复提供方复用原生会话 ID 时旧清理任务可能误删新聊天的问题。会话归属、删除回执与清理租约按绑定代际恢复，覆盖重试和进程重启。无法确认目标归属的历史清理任务会保留待核对，新聊天仍可继续使用。

完善 Harness 健康观测和上下文预算，贯通原生窗口发现、输出预留和交接大小限制。受审提供方描述符统一驱动运行时展示与创作能力，媒体 API 采用协议注册表和可中断、有界的响应处理。构建与发布工具补充严格类型覆盖。

[安装](./panda-docs/docs/installation.md) · [详情](./panda-docs/docs/releases.md#0222)

## v0.2.21

修复原生项目记忆的当前授权校验、MySQL 小连接池下的跨领域只读查询，以及绑定协议版本的媒体执行器任务恢复。OAuth 和 Drive 的取消链路覆盖发送前竞态、停滞响应与下载，单个请求取消不会中断其他请求共享的令牌刷新。

执行器恢复会区分协议版本暂不可用与凭据撤销，保留原始 taskId。旧程序写入后再升级时，历史任务可能保守停止，避免恢复已中断的授权历史。本版本不需要应用数据库表结构迁移，也无需更新基础镜像。
[安装](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md) · [详细说明](./panda-docs/docs/releases.md#0221)

## v0.2.20

在默认 Rocky Linux 9 基础镜像中集成经验证的 Miniforge3 / Conda 26.9.4，修复 Harness 活跃轮次超时问题，并统一运行实例 Provider 注册。
[Conda 环境](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/base-images.md#conda-环境) · [安装指南](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md) · [详细说明](./panda-docs/docs/releases.md#0220)

## v0.2.19

修复从全局会话列表新建会话时错误继承工作目录，以及草稿目录失效后的恢复问题；已有会话与托管项目不受影响。
[安装指南](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md) · [详细说明](./panda-docs/docs/releases.md#0219)

## v0.2.18

通过统一的 Harness 接口支持 Qwen Code 原生轮中插话，并完善消息投递确认机制。
[Qwen 轮中插话](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/harness-runtimes.md#qwen-轮中插话) · [安装指南](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md) · [详细说明](./panda-docs/docs/releases.md#0218)

## v0.2.17

恢复本地 Qwen Code 模型的真实会话用量统计，并补充本地模型用量排查 FAQ。
[Qwen 用量 FAQ](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/harness-runtimes.md#qwen-本地模型用量-faq-qwen-local-model-usage-faq) · [安装指南](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md) · [详细说明](./panda-docs/docs/releases.md#0217)

## v0.2.16

支持使用受支持的本地 Qwen Code 实例进行创作，新增按实例配置创作能力，并修复成品交付与失败重试问题。
[配置创作能力](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/harness-runtimes.md#配置创作能力) · [安装指南](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md) · [详细说明](./panda-docs/docs/releases.md#0216)

## v0.2.14

重设计 Harness Runtime 运行实例管理，新增独立模型与 Git 连接器，并优化桌面与移动端的实例配置体验。
[Harness 配置](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/harness-runtimes.md) · [安装指南](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md) · [详细说明](./panda-docs/docs/releases.md#0214)

## v0.2.13

新增 Qwen Code CLI 0.29.6，支持原生 ACP、图片输入、可见思考过程与统一权限设置。
[详细说明](./panda-docs/docs/releases.md#0213)

## v0.2.12

预装 MiniMax Code CLI 0.8.2，并修复会话中的 M4 推理配置。
[MiniMax Code](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/harness-runtimes.md#minimax-code) · [详细说明](./panda-docs/docs/releases.md#0212)

## v0.2.11

更新内置 Panda CLI，支持按权限操作项目、文档、技能、创作、助理、会话和发布。新创作默认选中文档；手机端使用独立媒体执行器图标，缺少必需执行器时自动禁用发送。
[安装指南](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md) · [CLI 指南](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/panda-cli.md) · [详细说明](./panda-docs/docs/releases.md#0211)

## v0.2.7

支持 Codex 处理期间随时补充消息、接回符合条件的共享 Codex 旧会话；新增项目记忆图谱地点筛选与分组、联网前优先检索记忆、可配置创作执行器及可浏览的存储连接。
[安装指南](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md) · [Harness 配置](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/harness-runtimes.md) · [详细说明](./panda-docs/docs/releases.md#027)

## v0.1.4

新增 ZCode 会话运行环境、通知中心和独立 SSH 终端，并改进多轮创作对话体验。
[安装指南](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md) · [升级说明](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/updates.md) · [Harness 配置](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/harness-runtimes.md)
