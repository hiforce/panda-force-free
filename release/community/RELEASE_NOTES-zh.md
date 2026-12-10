# PandaForce 版本说明

[English](./RELEASE_NOTES.md) · [完整版本历史与打包说明](./panda-docs/docs/releases.md)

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
