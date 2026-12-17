# u-bot Resources

## Knowledge

- [项目自带：docs/architecture_design.md](../docs/architecture_design.md)
  本项目架构 SSOT。Use for: 里程碑范围、数据模型、威胁模型。
- [项目自带：docs/adr/0001](../docs/adr/0001-separate-approval-and-single-use-execution-token.md)
  审批与一次性令牌分离的决策记录。Use for: 为什么令牌“消费优先于执行”。
- [项目自带：GLOSSARY.md](../GLOSSARY.md)
  术语表。Use for: 命名与概念定义。
- [FastAPI 官方文档](https://fastapi.tiangolo.com/)
  Use for: 路由、依赖注入（`Depends`）、异常处理。
- [Pydantic v2 官方文档](https://docs.pydantic.dev/latest/)
  Use for: `BaseModel`、`Field`、`field_validator`、`extra="forbid"`。
- [Python `hmac` 标准库文档](https://docs.python.org/3/library/hmac.html)
  Use for: HMAC 签名与 `compare_digest`（防时序攻击）。
- [RFC 2104: HMAC](https://www.rfc-editor.org/rfc/rfc2104)
  Use for: HMAC 的原始规范。
- [Python `asyncio` 文档](https://docs.python.org/3/library/asyncio.html)
  Use for: `async/await`、`asyncio.wait_for` 超时。

## Wisdom (Communities)

- [FastAPI GitHub Discussions](https://github.com/fastapi/fastapi/discussions)
  Use for: 框架用法与最佳实践提问。
- [Python 官方 Discourse](https://discuss.python.org/)
  Use for: 语言层面的问题。

## Gaps
- 缺少针对 MCP 协议与 Agent 决策层的高信源教程（M0 之后需要时补充）。
