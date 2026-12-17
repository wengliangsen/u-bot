# Mission: 读懂并能独立扩展 u-bot

## Why
u-bot 是由我（项目发起人）主导的企业级运维 Agent 底座，通过边构建边学习，系统掌握 Python、Agent、MCP、React 与安全架构（来源：`AGENTS.md` §5）。目标是不依赖 AI 也能解释、修改、扩展自己项目里的每一段代码。

## Success looks like
- 能口述一次 `POST /api/v1/intents/execute` 从请求到审计落库的完整链路及每层职责。
- 能解释为什么三权分立（决策 / 控制 / 执行）、令牌一次性、消费优先于执行。
- 能独立写一个新的只读插件工具并通过测试。
- 能读懂 `web/` 里登录与插件页面如何调用后端。

## Constraints
- 默认简体中文，保留必要英文术语；术语严守 `GLOSSARY.md`。
- 每课小步、可验证；先讲设计再看代码。

## Out of scope
- M1+ 业务插件（巡检、kb-tms、wecom 等）与 Deferred 组件（KillSwitch、Approval、SecretVault 的细节）暂不展开。
