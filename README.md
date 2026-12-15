# u-bot

面向个人与企业运维自动化的统一运维底座（Ops Core）。通过三权分立安全内核隔离 AI 决策、确定性策略审批与插件执行，并将巡检、知识库、浏览器自动化、企微通道与夜间网络变更以独立插件按需扩展。

> **当前状态**：架构设计与规范定义完成（`v4.4`），准备进入 **M0 详细实施规格与最小可验证底座编码** 阶段。

## 核心文档导航

- **架构设计（唯一事实来源）**：[docs/architecture_design.md](docs/architecture_design.md)
- **当前阶段详细规格（M0.1 → M0.4）**：[docs/specs/m0-spec.md](docs/specs/m0-spec.md)
- **编码与架构规范**：[AGENTS.md](AGENTS.md)
- **领域术语表**：[GLOSSARY.md](GLOSSARY.md)
- **架构决策记录（ADR）**：[ADR-0001：分离 Approval 与短时一次性 ExecutionToken](docs/adr/0001-separate-approval-and-single-use-execution-token.md)
- **GitHub Issue 协作规范**：[docs/agents/issue-tracker.md](docs/agents/issue-tracker.md)

## 参考学习项目

在设计与实现对应模块时，可结合以下开源项目对照学习：

1. **Pi Agent (`pi-mono`)** — 插件生命周期、扩展接口、工具注册与事件机制：[GitHub](https://github.com/badlogic/pi-mono)
2. **pi-durable-bot (Pots)** — Durable Journal 断点续跑、Inbox/Outbox 幂等、断联退避与一次性人工接管页：[GitHub](https://github.com/Crokily/pi-durable-bot)
3. **Google ADK (`adk-python`)** — Agent 组织、多 Agent 委派、工具调用与运行时：[GitHub](https://github.com/google/adk-python)
4. **Model Context Protocol (`python-sdk`)** — MCP Server、Tools、Resources、Prompts 与授权：[GitHub](https://github.com/modelcontextprotocol/python-sdk)
5. **LangGraph** — 状态机、持久化、人工审批与中断恢复：[GitHub](https://github.com/langchain-ai/langgraph)
6. **LiteLLM** — 模型统一接口、路由、预算与限流：[GitHub](https://github.com/BerriAI/litellm)
