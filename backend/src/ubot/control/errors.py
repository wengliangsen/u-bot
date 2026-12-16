from __future__ import annotations


class SecurityError(Exception):
    def __init__(
        self,
        error_code: str,
        message: str,
        *,
        status_code: int = 403,
    ) -> None:
        super().__init__(message)
        self.error_code = error_code
        self.message = message
        self.status_code = status_code
