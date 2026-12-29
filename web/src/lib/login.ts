import { ApiError } from "../api/client.ts";

export const LOGIN_USERNAME_MAX_LENGTH = 64;

export type LoginValidationResult =
  | { ok: true; username: string; password: string }
  | { ok: false; error: string };

export function validateLoginCredentials(
  rawUsername: string,
  rawPassword: string,
): LoginValidationResult {
  if (rawUsername.includes("\u0000") || rawPassword.includes("\u0000")) {
    return { ok: false, error: "用户名或密码包含非法控制字符" };
  }

  const username = rawUsername.trim();
  if (!username) {
    return { ok: false, error: "请输入用户名" };
  }
  if (username.length > LOGIN_USERNAME_MAX_LENGTH) {
    return {
      ok: false,
      error: `用户名长度不能超过 ${LOGIN_USERNAME_MAX_LENGTH} 个字符`,
    };
  }
  if (rawPassword.length === 0) {
    return { ok: false, error: "请输入密码" };
  }

  return { ok: true, username, password: rawPassword };
}

export function formatLoginError(err: unknown): string {
  if (err instanceof ApiError) {
    return `[${err.errorCode}] ${err.message}`;
  }
  return "无法连接到 u-bot 后端服务";
}
