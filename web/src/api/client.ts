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

function buildApiErrorFromBody(
  status: number,
  text: string,
  parsed: unknown,
  jsonValid: boolean,
  defaultPrefix: string,
): ApiError {
  const obj =
    parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  const errorCode =
    typeof obj.error_code === "string" ? obj.error_code : `HTTP_${status}`;
  const message =
    typeof obj.message === "string"
      ? obj.message
      : typeof obj.detail === "string"
        ? obj.detail
        : text && !jsonValid
          ? text.slice(0, 200)
          : `${defaultPrefix} ${status}`;
  const traceId = typeof obj.trace_id === "string" ? obj.trace_id : undefined;
  return new ApiError(status, errorCode, message, traceId);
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

  if (!response.ok) {
    throw buildApiErrorFromBody(
      response.status,
      text,
      parsed,
      jsonValid,
      "Request failed with status",
    );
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

export async function fetchPlugins(token: string, signal?: AbortSignal): Promise<PluginInfo[]> {
  const data = await requestJson<{ plugins: PluginInfo[] }>(
    "/api/v1/plugins",
    { method: "GET", signal },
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

function isAuditTraceDetail(value: unknown): value is AuditTraceDetail {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.trace_id === "string" &&
    Array.isArray(record.planes) &&
    Array.isArray(record.spans)
  );
}

export async function fetchAuditTraceDetail(
  token: string,
  traceId: string,
  signal?: AbortSignal,
): Promise<AuditTraceDetail> {
  const cleaned = traceId.trim();
  if (cleaned === "" || cleaned === "." || cleaned === ".." || cleaned.includes("\u0000")) {
    throw new ApiError(404, "AUDIT_TRACE_NOT_FOUND", `Audit trace '${traceId}' not found`);
  }
  const { status, data } = await requestJsonWithStatus<unknown>(
    `/api/v1/audit/traces/${encodeURIComponent(cleaned)}`,
    { method: "GET", signal },
    token,
  );
  if (!isAuditTraceDetail(data)) {
    throw new ApiError(
      status,
      "INVALID_RESPONSE",
      "Malformed audit trace detail response from server",
    );
  }
  return data;
}

interface SseParserState {
  isStreamStart: boolean;
  pendingCr: boolean;
  lineBuffer: string;
  eventType: string;
  dataLines: string[];
  lastEventId: string | undefined;
  retryMs: number | undefined;
}

function processSseLine(state: SseParserState, line: string): SseEvent | null {
  if (line === "") {
    if (state.dataLines.length === 0) {
      state.eventType = "";
      state.retryMs = undefined;
      return null;
    }

    const event: SseEvent = {
      event: state.eventType || "message",
      data: state.dataLines.join("\n"),
    };
    if (state.lastEventId !== undefined) {
      event.id = state.lastEventId;
    }
    if (state.retryMs !== undefined) {
      event.retry = state.retryMs;
    }

    state.eventType = "";
    state.dataLines.length = 0;
    state.retryMs = undefined;
    return event;
  }

  if (line.startsWith(":")) {
    return null;
  }

  const colonIndex = line.indexOf(":");
  const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
  let value = colonIndex === -1 ? "" : line.slice(colonIndex + 1);
  if (value.startsWith(" ")) {
    value = value.slice(1);
  }

  if (field === "event") {
    state.eventType = value;
  } else if (field === "data") {
    state.dataLines.push(value);
  } else if (field === "id") {
    if (!value.includes("\u0000")) {
      state.lastEventId = value;
    }
  } else if (field === "retry") {
    if (/^\d+$/.test(value)) {
      state.retryMs = Number.parseInt(value, 10);
    }
  }

  return null;
}

function consumeSseChunk(
  state: SseParserState,
  rawChunk: string,
  onEvent: (event: SseEvent) => void,
  signal?: AbortSignal,
): void {
  if (rawChunk.length === 0) {
    return;
  }

  let chunk = rawChunk;
  if (state.isStreamStart) {
    state.isStreamStart = false;
    if (chunk.charCodeAt(0) === 0xfeff) {
      chunk = chunk.slice(1);
      if (chunk.length === 0) {
        return;
      }
    }
  }

  let index = 0;
  if (state.pendingCr) {
    state.pendingCr = false;
    if (chunk.charCodeAt(0) === 0x0a) {
      index = 1;
    }
  }

  let lineStart = index;
  while (index < chunk.length) {
    if (signal?.aborted) {
      return;
    }
    const code = chunk.charCodeAt(index);
    if (code === 0x0d || code === 0x0a) {
      const segment = chunk.slice(lineStart, index);
      const line = state.lineBuffer.length > 0 ? state.lineBuffer + segment : segment;
      state.lineBuffer = "";

      if (code === 0x0d) {
        if (index + 1 < chunk.length) {
          index += chunk.charCodeAt(index + 1) === 0x0a ? 2 : 1;
        } else {
          state.pendingCr = true;
          index += 1;
        }
      } else {
        index += 1;
      }
      lineStart = index;

      const event = processSseLine(state, line);
      if (event) {
        if (signal?.aborted) {
          return;
        }
        onEvent(event);
        if (signal?.aborted) {
          return;
        }
      }
    } else {
      index += 1;
    }
  }

  if (lineStart < chunk.length) {
    state.lineBuffer += chunk.slice(lineStart);
  }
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
    throw buildApiErrorFromBody(
      response.status,
      text,
      parsed,
      jsonValid,
      "SSE connection failed with status",
    );
  }

  if (!response.body) {
    throw new ApiError(response.status, "SSE_UNSUPPORTED", "ReadableStream body is unavailable");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const parserState: SseParserState = {
    isStreamStart: true,
    pendingCr: false,
    lineBuffer: "",
    eventType: "",
    dataLines: [],
    lastEventId: options.lastEventId,
    retryMs: undefined,
  };
  let streamDone = false;

  try {
    while (true) {
      if (options.signal?.aborted) {
        break;
      }
      const { value, done } = await reader.read();
      if (done) {
        streamDone = true;
        decoder.decode();
        break;
      }
      if (options.signal?.aborted) {
        break;
      }
      const chunk = decoder.decode(value, { stream: true });
      consumeSseChunk(parserState, chunk, options.onEvent, options.signal);
      if (options.signal?.aborted) {
        break;
      }
    }
  } finally {
    if (!streamDone) {
      await reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }
}
