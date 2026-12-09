# Git 提交与推送规范

本规范基于 **Conventional Commits（约定式提交）**，结合 `u-bot` 的底座分层与插件化架构制定，确保在 `git log` 与 GitHub 仓库中能够一眼识别每次变更的**性质、影响模块与对应功能**。

---

## 1. 提交信息格式

```text
<type>(<scope>): <中文简短摘要，保留核心英文术语>

[可选正文：说明「为什么改」与关键取舍，不重复代码细节]

[可选脚注：Refs #12 或 Closes #12]
```

- **语言策略**：`type` 与 `scope` 固定使用**英文**（便于过滤与工具解析）；摘要与正文使用**简体中文为主、核心架构术语保留英文**（术语命名对齐 [GLOSSARY.md](../../GLOSSARY.md)，如 `ExecutionToken`、`ToolBus`、`KillSwitch`、`SecretVault`）。
- **长度建议**：标题行尽量控制在 **50 个字符**以内，末尾不加句号。

---

## 2. `type`（变更性质）

| `type` | 含义 | 适用场景 |
| :--- | :--- | :--- |
| `feat` | **新增功能** | 新接口、新插件、新页面、新安全能力 |
| `fix` | **修复缺陷** | Bug 修复、边界条件修正、安全漏洞修复 |
| `docs` | **文档变更** | `README.md`、`docs/`、ADR、`GLOSSARY.md`、`AGENTS.md` |
| `refactor` | **代码重构** | 既不修 Bug 也不加功能的结构调整 |
| `test` | **测试相关** | 新增或修改单元测试 / 集成测试（`pytest`） |
| `chore` | **工程杂项** | 依赖更新（`uv` / `npm`）、`.gitignore`、CI 配置 |

---

## 3. `scope`（影响范围）

按 [AGENTS.md](../../AGENTS.md) 与 [架构设计文档](../architecture_design.md) 的模块边界划分：

- **底座核心**：
  - `control`：策略引擎、`PolicyDecision`、审批流、`ExecutionToken`、`KillSwitch`
  - `execution`：`ToolBus`、`PluginHost`、`SecretVault`、`Redactor`、`AuditSpan`
  - `agents`：决策 Agent、`ApproverAgent`、`ModelRouter`
  - `cmdb` / `incident` / `skills`：对应底座基础域或 `SkillRegistry`
  - `web`：React + TypeScript 运维控制台
- **业务插件**：`plugin/<id>`（例如 `plugin/demo-ops`、`plugin/net-cam-inspector`、`plugin/kb-tms`）
- **文档与工程**：`docs`、`adr`、`deps`、`ci`

---

## 4. 提交示例

```text
feat(control): 实现 ExecutionToken 单次原子消费与防重放校验
fix(execution): 修复 SecretVault 跨插件读取前缀越权问题
feat(plugin/demo-ops): 新增演示巡检插件与只读探针工具
docs(adr): 新增 ADR-0001 分离审批与单次执行令牌
docs(agents): 新增 Git 提交规范并更新 Issue 协作说明
chore: 将 .codemap/ 加入 .gitignore 避免误提交本地索引
```

---

## 5. 推送前检查清单

1. **按独立意图拆分提交**：文档、底座安全内核与业务插件分开提交，避免单个大提交混杂无关修改。
2. **关联 Issue**：涉及具体任务时，在正文或脚注添加 `Refs #编号` 或 `Closes #编号`（规范见 [issue-tracker.md](issue-tracker.md)）。
3. **敏感与本地文件检查**：执行 `git status` 确认未包含 `.env`、`.vault.key`、本地 `.db`、密钥或 `.codemap/` 等本地产物。
4. **门禁验证**（当 `backend/` 或 `web/` 已初始化且有对应变更时）：
   - `cd backend && uv run pytest -v` 全部通过；
   - `cd web && npm run build` 零报错。
