import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, Eye, EyeOff, Loader2, ShieldCheck } from "lucide-react";
import { type AuthSession, login } from "@/api/client";
import { Button } from "@/components/ui/button";
import {
  LOGIN_USERNAME_MAX_LENGTH,
  type LoginErrorField,
  classifyLoginErrorField,
  formatLoginError,
  validateLoginCredentials,
} from "@/lib/login";
import { PALETTE_STORAGE_KEY, initPalette } from "@/lib/palette";

interface LoginPageProps {
  onLoggedIn: (session: AuthSession) => void;
}

interface LoginErrorState {
  message: string;
  field: LoginErrorField;
}

export function LoginPage({ onLoggedIn }: LoginPageProps) {
  const headingId = useId();
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [errorState, setErrorState] = useState<LoginErrorState | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    initPalette();

    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === PALETTE_STORAGE_KEY) {
        initPalette();
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => {
      mountedRef.current = false;
      window.removeEventListener("storage", handleStorage);
    };
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) {
      return;
    }

    const validation = validateLoginCredentials(username, password);
    if (!validation.ok) {
      setErrorState({ message: validation.error, field: validation.field });
      return;
    }

    submittingRef.current = true;
    setErrorState(null);
    setSubmitting(true);
    try {
      const session = await login(validation.username, validation.password);
      if (!mountedRef.current) {
        return;
      }
      onLoggedIn(session);
    } catch (err) {
      if (!mountedRef.current) {
        return;
      }
      setErrorState({
        message: formatLoginError(err),
        field: classifyLoginErrorField(err),
      });
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  }

  const usernameInvalid =
    errorState !== null &&
    (errorState.field === "username" || errorState.field === "credentials");
  const passwordInvalid =
    errorState !== null &&
    (errorState.field === "password" || errorState.field === "credentials");

  return (
    <main className="flex min-h-screen w-full flex-col items-center justify-center bg-ds-surface-subtle px-4 py-8 text-ds-ink">
      <section
        aria-labelledby={headingId}
        className="w-full max-w-[400px] overflow-hidden rounded-lg border border-ds-hairline bg-ds-surface"
      >
        <div className="flex h-[46px] items-center justify-between border-b border-ds-hairline px-6">
          <div className="flex items-center gap-2">
            <span
              className="size-2.5 shrink-0 rounded-sm bg-brand transition-colors"
              aria-hidden="true"
            />
            <span className="text-sm font-display font-semibold tracking-tight text-ds-ink">u-bot</span>
            <span className="rounded bg-brand-soft px-1.5 py-0.5 text-[10px] font-semibold leading-none text-brand-soft-text transition-colors">
              M0
            </span>
          </div>
          <span className="text-[10px] font-medium uppercase tracking-[0.06em] text-ds-ink-faint">
            Ops Core
          </span>
        </div>

        <div className="space-y-5 px-6 py-6">
          <div>
            <h1
              id={headingId}
              className="text-[18px] font-semibold leading-tight tracking-[-0.02em] text-ds-ink text-balance"
            >
              u-bot 运维控制台
            </h1>
            <p className="mt-1.5 max-w-[40ic] text-xs leading-[1.6] text-ds-ink-faint text-pretty">
              登录后以唯一{" "}
              <code className="rounded bg-ds-surface-muted/80 px-1 py-px font-mono text-[0.9em] text-ds-ink-secondary">
                Actor
              </code>{" "}
              身份接入三权分立安全执行链路，操作与审批均绑定独立{" "}
              <code className="rounded bg-ds-surface-muted/80 px-1 py-px font-mono text-[0.9em] text-ds-ink-secondary">
                actor_id
              </code>
              。
            </p>
          </div>

          {errorState && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-[1.6] text-danger-text"
            >
              <AlertTriangle
                className="mt-0.5 size-4 shrink-0 text-danger"
                aria-hidden="true"
              />
              <span className="min-w-0 break-words">{errorState.message}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="username"
                className="block text-xs font-medium text-ds-ink-secondary"
              >
                用户名
              </label>
              <input
                id="username"
                name="username"
                type="text"
                autoComplete="username"
                placeholder="admin / operator / viewer"
                maxLength={LOGIN_USERNAME_MAX_LENGTH}
                value={username}
                disabled={submitting}
                aria-invalid={usernameInvalid}
                onChange={(e) => {
                  setUsername(e.target.value);
                  if (errorState) setErrorState(null);
                }}
                required
                className="block h-9 w-full rounded-md border border-ds-hairline-strong bg-ds-surface px-3 text-sm text-ds-ink placeholder:text-ds-ink-faint/70 transition-colors focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] disabled:cursor-not-allowed disabled:bg-ds-surface-subtle disabled:opacity-60"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="password"
                className="block text-xs font-medium text-ds-ink-secondary"
              >
                密码
              </label>
              <div className="relative">
                <input
                  id="password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  placeholder="请输入账户密码"
                  value={password}
                  disabled={submitting}
                  aria-invalid={passwordInvalid}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (errorState) setErrorState(null);
                  }}
                  required
                  className="block h-9 w-full rounded-md border border-ds-hairline-strong bg-ds-surface pl-3 pr-9 text-sm text-ds-ink placeholder:text-ds-ink-faint/70 transition-colors focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] disabled:cursor-not-allowed disabled:bg-ds-surface-subtle disabled:opacity-60"
                />
                <button
                  type="button"
                  disabled={submitting}
                  aria-label={showPassword ? "隐藏密码" : "显示密码"}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-1 top-1/2 inline-flex size-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-ds-ink-faint transition-colors hover:bg-ds-surface-muted hover:text-ds-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] disabled:pointer-events-none disabled:opacity-50"
                >
                  {showPassword ? (
                    <EyeOff className="size-3.5" aria-hidden="true" />
                  ) : (
                    <Eye className="size-3.5" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={submitting}
              className="w-full"
            >
              {submitting ? (
                <>
                  <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />
                  <span>登录中...</span>
                </>
              ) : (
                "登录"
              )}
            </Button>
          </form>
        </div>

        <div className="border-t border-ds-hairline bg-ds-surface-subtle/60 px-6 py-3.5">
          <div className="flex items-start gap-2 text-[11px] leading-[1.55] text-ds-ink-faint">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-brand" aria-hidden="true" />
            <p className="max-w-[40ic] text-pretty">
              支持{" "}
              <code className="rounded bg-ds-surface-muted/80 px-1 py-px font-mono text-[0.9em] text-ds-ink-secondary">
                admin
              </code>{" "}
              /{" "}
              <code className="rounded bg-ds-surface-muted/80 px-1 py-px font-mono text-[0.9em] text-ds-ink-secondary">
                operator
              </code>{" "}
              /{" "}
              <code className="rounded bg-ds-surface-muted/80 px-1 py-px font-mono text-[0.9em] text-ds-ink-secondary">
                viewer
              </code>{" "}
              角色隔离登录；前端绝不缓存或回显后端密钥，认证通过后默认进入运行总览。
            </p>
          </div>
        </div>
      </section>
    </main>
  );
}
