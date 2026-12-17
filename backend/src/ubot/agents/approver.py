from __future__ import annotations

import json

from ubot.control.models import ActionIntent, RiskLevel


class ApproverAgent:
    """Advisory-only risk pre-review agent in the Decision Plane.

    Architectural invariant: this class has zero access to ApprovalRepository,
    PolicyEngine, ExecutionTokenService, or ToolBus, so it can never approve
    requests or issue ExecutionTokens.
    """

    def summarize_risk(self, intent: ActionIntent, risk_level: RiskLevel) -> str:
        args_preview = json.dumps(intent.arguments, ensure_ascii=False, sort_keys=True)
        if len(args_preview) > 240:
            args_preview = args_preview[:237] + "..."

        level_desc = (
            "即时确认写操作（需管理员批准后立即执行）"
            if risk_level is RiskLevel.WRITE_CONFIRM
            else "跨时段锁定写操作（需管理员批准并匹配执行时间窗）"
        )
        return (
            f"[Advisory Only 风险预审] 主体 {intent.actor_id} 请求调用 "
            f"{intent.plugin_id}/{intent.tool_name}（RiskLevel={risk_level.value}：{level_desc}）。"
            f"参数预览：{args_preview}。"
            f"请在批准前核对目标对象影响面与 intent_sha256 指纹。"
        )
