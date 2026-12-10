# PandaForce 版本说明

[English](./RELEASE_NOTES.md) · [完整版本历史与打包说明](./panda-docs/docs/releases.md)

## v0.2.20

PandaForce 0.2.20 在默认 Rocky Linux 9 基础镜像中集成经过验证的 Miniforge3/Conda，修复 Harness 活跃轮次超时，并统一运行实例 Provider 注册。[Conda 环境](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/base-images.md#conda-环境) · [安装](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md) · [版本说明](./panda-docs/docs/releases.md#0220)

## v0.2.19

PandaForce 0.2.19 修复从全局会话列表新建会话错误继承工作目录，以及草稿目录失效后的恢复问题，保留已有会话和项目工作目录。[安装发行镜像](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md) · [版本说明](./panda-docs/docs/releases.md#0219)

## v0.2.18

PandaForce 0.2.18 增加 Qwen Code 原生轮中插话，复用统一 Harness 接口，并完善消息投递确认。[Qwen 插话指南](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/harness-runtimes.md#qwen-轮中插话) · [安装发行镜像](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md) · [版本说明](./panda-docs/docs/releases.md#0218)

## v0.2.17

PandaForce 0.2.17 修复本地 Qwen Code 会话真实用量统计，并增加[本地模型用量 FAQ](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/harness-runtimes.md#qwen-本地模型用量-faq)。[安装发行镜像](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md) · [版本说明](./panda-docs/docs/releases.md#0217)

## v0.2.16

PandaForce 0.2.16 支持本地 Qwen Code 创作与按实例配置创作能力，并修复成品交付及重复失败重试问题。[安装发行镜像](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md) · [版本说明](./panda-docs/docs/releases.md#0216)

## v0.2.14

PandaForce 0.2.14 重设计 [Harness Runtime 运行实例管理](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/harness-runtimes.md#同时使用多个命名实例)，支持独立模型与 Git 连接器，优化桌面和移动端配置。[安装发行镜像](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md) · [版本说明](./panda-docs/docs/releases.md#0214)

## v0.2.13

PandaForce 0.2.13 新增 Qwen Code CLI 0.29.6，支持原生 ACP、多模态会话、可见思考及统一权限设置。[版本说明](./panda-docs/docs/releases.md#0213)

## v0.2.12

PandaForce 0.2.12 预装 [MiniMax Code CLI 0.8.2](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/harness-runtimes.md#minimax-code)，修复了会话的 M4 推理配置。[版本说明](./panda-docs/docs/releases.md#0212)

## v0.2.11

PandaForce 0.2.11 内置 Panda CLI 1.7.2，支持按权限操作项目、文档、技能、创作、助理、会话和发布。[安装发行镜像 →](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md) · [发行说明 →](./panda-docs/docs/releases.md#0211) · [CLI 指南 →](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/panda-cli.md)

创作默认选中文档，类型菜单只显示具体类型。手机端使用独立执行器图标，缺少必需的执行器时，发送按钮不可用。

## v0.2.7

PandaForce 0.2.7 Codex 正在处理时可以补充消息，符合条件的旧项目会话可以接回共享 Codex。支持按地点筛选和分组项目记忆，联网补充前先取用相关记忆，并包含可配置的创作执行器和可浏览的存储连接。旧版 Codex CLI 会话可以打开和翻阅，发送一条只显示一次。[安装发行镜像 →](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/installation.md) · [发行说明 →](./panda-docs/docs/releases.md#027) · [Harness 配置 →](./panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current/harness-runtimes.md)
