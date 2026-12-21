from __future__ import annotations


class SecurityError(Exception):
    def __init__(
        self,
        error_code: str,
        message: str,
        *,
        status_code: int = 403,
        trace_id: str | None = None,
    ) -> None:
        super().__init__(message)
        self.error_code = error_code
        self.message = message
        self.status_code = status_code
        self.trace_id = trace_id
