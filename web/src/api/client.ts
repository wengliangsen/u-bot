export type ActorRole = "admin" | "operator" | "viewer";
export type RiskLevel = "read" | "write_confirm" | "write_locked";
export type PolicyVerdict = "ALLOW" | "REQUIRE_APPROVAL" | "DENY";

export interface AuthSession {
  accessToken: string;
  actorId: string;
  username: string;
  role: ActorRole;
}

export interface PluginToolInfo {
  name: string;
  entrypoint: string;
  risk_level: RiskLevel;
  timeout_sec: number;
}

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  description: string;
  sha256: string;
  verified: boolean;
  permissions: {
    network: string[];
    secrets: string[];
    write_ops: boolean;
  };
  tools: PluginToolInfo[];
}

export interface ExecuteIntentResult {
  trace_id: string;
  intent_id: string;
  intent_sha256: string;
  actor_id: string;
  verdict: PolicyVerdict;
  risk_level: RiskLevel;
  output: Record<string, unknown>;
}

export class ApiError extends Error {
  readonly status: number;
  readonly errorCode: string;
  readonly traceId?: string;

  constructor(status: number, errorCode: string, message: string, traceId?: string) {
    super(message);
    this.status = status;
    this.errorCode = errorCode;
    this.traceId = traceId;
  }
}

const SESSION_KEY = "ubot_session";

export function loadSession(): AuthSession | null {
  const raw = sessionStorage.getItem(SESSION_KEY);
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as AuthSession;
  } catch {
    sessionStorage.removeItem(SESSION_KEY);
    return null;
  }
}

export function saveSession(session: AuthSession): void {
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession(): void {
  sessionStorage.removeItem(SESSION_KEY);
}

async function requestJson<T>(
  path: string,
  options: RequestInit = {},
  token?: string,
): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set("Content-Type", "application/json");
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const response = await fetch(path, { ...options, headers });
  const text = await response.text();
  let parsed: unknown = {};
  let jsonValid = true;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      jsonValid = false;
      parsed = {};
    }
  }
  const obj =
    parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};

  if (!response.ok) {
    const errorCode =
      typeof obj.error_code === "string" ? obj.error_code : `HTTP_${response.status}`;
    const message =
      typeof obj.message === "string"
        ? obj.message
        : typeof obj.detail === "string"
          ? obj.detail
          : text && !jsonValid
            ? text.slice(0, 200)
            : `Request failed with status ${response.status}`;
    const traceId = typeof obj.trace_id === "string" ? obj.trace_id : undefined;
    throw new ApiError(response.status, errorCode, message, traceId);
  }

  if (!jsonValid) {
    throw new ApiError(response.status, "INVALID_RESPONSE", "Expected JSON response from server");
  }

  return parsed as T;
}

export async function login(username: string, password: string): Promise<AuthSession> {
  const data = await requestJson<{
    access_token: string;
    actor_id: string;
    username: string;
    role: ActorRole;
  }>("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });

  const session: AuthSession = {
    accessToken: data.access_token,
    actorId: data.actor_id,
    username: data.username,
    role: data.role,
  };
  saveSession(session);
  return session;
}

export async function fetchPlugins(token: string): Promise<PluginInfo[]> {
  const data = await requestJson<{ plugins: PluginInfo[] }>(
    "/api/v1/plugins",
    { method: "GET" },
    token,
  );
  return data.plugins;
}

export async function executeIntent(
  token: string,
  payload: {
    plugin_id: string;
    tool_name: string;
    arguments: Record<string, unknown>;
  },
): Promise<ExecuteIntentResult> {
  return requestJson<ExecuteIntentResult>(
    "/api/v1/intents/execute",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    token,
  );
}
