# Issue 协作规范（GitHub）

本仓库的任务与规格说明托管在 GitHub Issues（`wengliangsen/u-bot`），统一通过 `gh` CLI 操作。

## 常用命令

- **创建 Issue**：`gh issue create --title "..." --body "..."`（多行正文使用 heredoc）。
- **读取 Issue**：`gh issue view <number> --json number,title,body,labels,comments`。
- **列出 Issue**：`gh issue list --state open --json number,title,body,labels`，按需配合 `--label` 过滤。
- **评论 / 打标**：`gh issue comment <number> --body "..."`；`gh issue edit <number> --add-label "..."` / `--remove-label "..."`。
- **关闭 Issue**：先用 `gh issue comment <number> --body "..."` 说明关闭原因，再执行 `gh issue close <number>`。
- **查询依赖与子任务（如需 `gh api`）**：统一使用 `gh api` 原生占位符 `{owner}/{repo}`（例如 `gh api repos/{owner}/{repo}/issues/<n>`），不要写成 `<owner>/<repo>`。

## 仓库归属校验

在每次会话首次执行 `gh issue create` 前，先运行 `gh repo view --json nameWithOwner` 确认目标仓库为 `wengliangsen/u-bot`；在 Fork 仓库中 `gh` 可能默认指向上游父仓库，切勿向外部仓库误提 Issue。

## 标准 Triage 标签

| 标签 | 含义 |
| :--- | :--- |
| `needs-triage` | 新建 Issue，待分类确认 |
| `needs-info` | 信息不足，等待补充背景或复现条件 |
| `ready-for-agent` | 规格明确，可交由编码 Agent 直接执行 |
| `ready-for-human` | 需要人类决策、审批或手工操作 |
| `wontfix` | 不计划实现或已决定关闭 |
