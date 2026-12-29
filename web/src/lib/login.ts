import { ApiError } from "../api/client.ts";

export const LOGIN_USERNAME_MAX_LENGTH = 64;

export type LoginErrorField = "username" | "password" | "credentials" | "network";

export type LoginValidationResult =
  | { ok: true; username: string; password: string }
  | { ok: false; error: string; field: "username" | "password" };

export function validateLoginCredentials(
  rawUsername: string,
  rawPassword: string,
): LoginValidationResult {
  if (rawUsername.includes("\u0000")) {
    return { ok: false, error: "用户名包含非法控制字符", field: "username" };
  }
  if (rawPassword.includes("\u0000")) {
    return { ok: false, error: "密码包含非法控制字符", field: "password" };
  }

  const username = rawUsername.trim();
  if (!username) {
    return { ok: false, error: "请输入用户名", field: "username" };
  }
  if (username.length > LOGIN_USERNAME_MAX_LENGTH) {
    return {
      ok: false,
      error: `用户名长度不能超过 ${LOGIN_USERNAME_MAX_LENGTH} 个字符`,
      field: "username",
    };
  }
  if (rawPassword.length === 0) {
    return { ok: false, error: "请输入密码", field: "password" };
  }

  return { ok: true, username, password: rawPassword };
}

export function formatLoginError(err: unknown): string {
  if (err instanceof ApiError) {
    return `[${err.errorCode}] ${err.message}`;
  }
  return "无法连接到 u-bot 后端服务";
}

export function classifyLoginErrorField(err: unknown): "credentials" | "network" {
  if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
    return "credentials";
  }
  return "network";
}
