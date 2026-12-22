export type ActorRole = "admin" | "operator" | "viewer";
export type RiskLevel = "read" | "write_confirm" | "write_locked";
export type PolicyVerdict = "ALLOW" | "REQUIRE_APPROVAL" | "DENY";
export type ApprovalStatus =
  | "PENDING"
  | "APPROVED"
  | "TOKEN_ISSUED"
  | "REJECTED"
  | "EXPIRED"
  | "REVOKED";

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

export interface PendingApprovalResult {
  status: "APPROVAL_REQUIRED";
  trace_id: string;
  intent_id: string;
  intent_sha256: string;
  actor_id: string;
  verdict: PolicyVerdict;
  risk_level: RiskLevel;
  approval_id: string;
  risk_summary: string | null;
}

export type ExecuteIntentOutcome =
  | { kind: "executed"; data: ExecuteIntentResult }
  | { kind: "pending_approval"; data: PendingApprovalResult };

export interface ApprovalInfo {
  id: string;
  trace_id: string;
  intent_id: string;
  intent_sha256: string;
  actor_id: string;
  plugin_id: string;
  tool_name: string;
  arguments: Record<string, unknown>;
  risk_level: RiskLevel;
  risk_summary: string | null;
  status: ApprovalStatus;
  approved_by: string | null;
  reject_reason: string | null;
  window_start: string | null;
  window_end: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface ApproveExecutionResult {
  approval: ApprovalInfo;
  trace_id: string;
  intent_sha256: string;
  output: Record<string, unknown>;
}

export interface KillSwitchStatus {
  active: boolean;
  reason: string | null;
  updated_by: string | null;
  updated_at: string | null;
}

export type SkillRole = "executor" | "approver" | "verifier";
export type SkillSource = "project" | "plugin" | "user_home";

export interface SkillIndexItem {
  skill_id: string;
  name: string;
  description: string;
  tags: string[];
  role: SkillRole;
  source: SkillSource;
  plugin_id: string | null;
}

export interface SkillDetail extends SkillIndexItem {
  body: string;
  references: string[];
  trace_id: string;
}

export interface SkillReferenceContent {
  skill_id: string;
  path: string;
  content: string;
  trace_id: string;
}

export type AuditPlane = "decision" | "control" | "execution";
export type AuditStatus = "STARTED" | "COMPLETED" | "FAILED" | "DENIED";

export interface AuditSpanItem {
  id: string;
  trace_id: string;
  parent_span_id: string | null;
  plane: AuditPlane;
  action: string;
  actor_id: string;
  plugin_id: string | null;
  tool_name: string | null;
  skill_id: string | null;
  status: AuditStatus;
  payload_json: Record<string, unknown>;
  created_at: string;
}

export interface AuditTraceSummary {
  trace_id: string;
  span_count: number;
  planes: AuditPlane[];
  actor_ids: string[];
  actions: string[];
  plugin_id: string | null;
  tool_name: string | null;
  skill_id: string | null;
  latest_status: AuditStatus;
  has_denied_or_failed: boolean;
  started_at: string;
  ended_at: string;
}

export interface AuditTraceListPage {
  traces: AuditTraceSummary[];
  page: number;
  page_size: number;
  total: number;
  has_next: boolean;
}

export interface AuditTraceDetail {
  trace_id: string;
  span_count: number;
  planes: AuditPlane[];
  started_at: string;
  ended_at: string;
  spans: AuditSpanItem[];
}

export interface SseEvent {
  event: string;
  data: string;
  id?: string;
  retry?: number;
}

export interface SseStreamOptions {
  token?: string;
  headers?: HeadersInit;
  signal?: AbortSignal;
  lastEventId?: string;
  onEvent: (event: SseEvent) => void;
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

export function formatApiError(
  err: unknown,
  onAuthExpired: () => void,
  fallback: string,
): string | null {
  if (err instanceof ApiError && err.status === 401) {
    onAuthExpired();
    return null;
  }
  if (err instanceof ApiError) {
    return `[${err.errorCode}] ${err.message}`;
  }
  return fallback;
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

async function requestJsonWithStatus<T>(
  path: string,
  options: RequestInit = {},
  token?: string,
): Promise<{ status: number; data: T }> {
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

  return { status: response.status, data: parsed as T };
}

async function requestJson<T>(
  path: string,
  options: RequestInit = {},
  token?: string,
): Promise<T> {
  const { data } = await requestJsonWithStatus<T>(path, options, token);
  return data;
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
): Promise<ExecuteIntentOutcome> {
  const { status, data } = await requestJsonWithStatus<
    ExecuteIntentResult | PendingApprovalResult
  >(
    "/api/v1/intents/execute",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    token,
  );
  if (status === 202) {
    return { kind: "pending_approval", data: data as PendingApprovalResult };
  }
  return { kind: "executed", data: data as ExecuteIntentResult };
}

export async function fetchApprovals(
  token: string,
  status?: ApprovalStatus,
  signal?: AbortSignal,
): Promise<ApprovalInfo[]> {
  const query = status ? `?status=${encodeURIComponent(status)}` : "";
  const data = await requestJson<{ approvals: ApprovalInfo[] }>(
    `/api/v1/approvals${query}`,
    { method: "GET", signal },
    token,
  );
  return data.approvals;
}

export async function approveApproval(
  token: string,
  approvalId: string,
): Promise<ApproveExecutionResult> {
  return requestJson<ApproveExecutionResult>(
    `/api/v1/approvals/${encodeURIComponent(approvalId)}/approve`,
    { method: "POST" },
    token,
  );
}

export async function rejectApproval(
  token: string,
  approvalId: string,
  reason: string,
): Promise<ApprovalInfo> {
  const data = await requestJson<{ approval: ApprovalInfo }>(
    `/api/v1/approvals/${encodeURIComponent(approvalId)}/reject`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    },
    token,
  );
  return data.approval;
}

export async function fetchKillSwitch(
  token: string,
  signal?: AbortSignal,
): Promise<KillSwitchStatus> {
  return requestJson<KillSwitchStatus>(
    "/api/v1/system/kill-switch",
    { method: "GET", signal },
    token,
  );
}

export async function updateKillSwitch(
  token: string,
  payload: { active: boolean; reason: string },
): Promise<KillSwitchStatus> {
  return requestJson<KillSwitchStatus>(
    "/api/v1/system/kill-switch",
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
    token,
  );
}

export async function fetchSkills(
  token: string,
  role?: SkillRole,
  signal?: AbortSignal,
): Promise<SkillIndexItem[]> {
  const query = role ? `?role=${encodeURIComponent(role)}` : "";
  const data = await requestJson<{ skills: SkillIndexItem[] }>(
    `/api/v1/skills${query}`,
    { method: "GET", signal },
    token,
  );
  return data.skills;
}

export async function fetchSkillDetail(
  token: string,
  skillId: string,
  signal?: AbortSignal,
): Promise<SkillDetail> {
  return requestJson<SkillDetail>(
    `/api/v1/skills/${encodeURIComponent(skillId)}`,
    { method: "GET", signal },
    token,
  );
}

export async function fetchSkillReference(
  token: string,
  skillId: string,
  refPath: string,
  signal?: AbortSignal,
): Promise<SkillReferenceContent> {
  return requestJson<SkillReferenceContent>(
    `/api/v1/skills/${encodeURIComponent(skillId)}/references?path=${encodeURIComponent(refPath)}`,
    { method: "GET", signal },
    token,
  );
}

export async function fetchAuditTraces(
  token: string,
  params?: {
    page?: number;
    pageSize?: number;
    plane?: AuditPlane;
    status?: AuditStatus;
    actorId?: string;
  },
  signal?: AbortSignal,
): Promise<AuditTraceListPage> {
  const query = new URLSearchParams();
  if (params?.page !== undefined) {
    query.set("page", String(params.page));
  }
  if (params?.pageSize !== undefined) {
    query.set("page_size", String(params.pageSize));
  }
  if (params?.plane) {
    query.set("plane", params.plane);
  }
  if (params?.status) {
    query.set("status", params.status);
  }
  if (params?.actorId) {
    query.set("actor_id", params.actorId);
  }
  const qs = query.toString();
  return requestJson<AuditTraceListPage>(
    `/api/v1/audit/traces${qs ? `?${qs}` : ""}`,
    { method: "GET", signal },
    token,
  );
}

export async function fetchAuditTraceDetail(
  token: string,
  traceId: string,
  signal?: AbortSignal,
): Promise<AuditTraceDetail> {
  return requestJson<AuditTraceDetail>(
    `/api/v1/audit/traces/${encodeURIComponent(traceId)}`,
    { method: "GET", signal },
    token,
  );
}

function parseSseEventBlock(block: string): SseEvent | null {
  const lines = block.split(/\r\n|\n|\r/);
  let eventName = "message";
  const dataLines: string[] = [];
  let eventId: string | undefined;
  let retryMs: number | undefined;

  for (const line of lines) {
    if (!line || line.startsWith(":")) {
      continue;
    }
    const colonIndex = line.indexOf(":");
    const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
    let value = colonIndex === -1 ? "" : line.slice(colonIndex + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }
    if (field === "event") {
      eventName = value || "message";
    } else if (field === "data") {
      dataLines.push(value);
    } else if (field === "id") {
      if (!value.includes("\u0000")) {
        eventId = value;
      }
    } else if (field === "retry") {
      if (/^\d+$/.test(value)) {
        retryMs = Number.parseInt(value, 10);
      }
    }
  }

  if (dataLines.length === 0 && eventId === undefined && retryMs === undefined) {
    return null;
  }

  const parsed: SseEvent = {
    event: eventName,
    data: dataLines.join("\n"),
  };
  if (eventId !== undefined) {
    parsed.id = eventId;
  }
  if (retryMs !== undefined) {
    parsed.retry = retryMs;
  }
  return parsed;
}

/**
 * Fetch-based streaming SSE client carrying Authorization Bearer headers.
 * Preferred over native EventSource, which cannot attach custom Authorization headers.
 */
export async function streamSse(path: string, options: SseStreamOptions): Promise<void> {
  const headers = new Headers(options.headers);
  headers.set("Accept", "text/event-stream");
  headers.set("Cache-Control", "no-cache");
  if (options.token) {
    headers.set("Authorization", `Bearer ${options.token}`);
  }
  if (options.lastEventId) {
    headers.set("Last-Event-ID", options.lastEventId);
  }

  const response = await fetch(path, {
    method: "GET",
    headers,
    signal: options.signal,
  });

  if (!response.ok) {
    const text = await response.text();
    let obj: Record<string, unknown> = {};
    try {
      const parsed: unknown = text ? JSON.parse(text) : {};
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      obj = {};
    }
    const errorCode =
      typeof obj.error_code === "string" ? obj.error_code : `HTTP_${response.status}`;
    const message =
      typeof obj.message === "string"
        ? obj.message
        : text
          ? text.slice(0, 200)
          : `SSE connection failed with status ${response.status}`;
    const traceId = typeof obj.trace_id === "string" ? obj.trace_id : undefined;
    throw new ApiError(response.status, errorCode, message, traceId);
  }

  if (!response.body) {
    throw new ApiError(response.status, "SSE_UNSUPPORTED", "ReadableStream body is unavailable");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r\n\r\n|\n\n|\r\r/);
      buffer = blocks.pop() ?? "";
      for (const block of blocks) {
        const parsed = parseSseEventBlock(block);
        if (parsed) {
          options.onEvent(parsed);
        }
      }
    }
    if (buffer.trim()) {
      const trailing = parseSseEventBlock(buffer);
      if (trailing) {
        options.onEvent(trailing);
      }
    }
  } finally {
    reader.releaseLock();
  }
}
