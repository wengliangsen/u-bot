import { useCallback, useRef, useState } from "react";
import { Link, Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { type AuthSession, clearSession, loadSession } from "@/api/client";
import { Layout } from "@/components/Layout";
import { Button } from "@/components/ui/button";
import { ApprovalsPage } from "@/pages/ApprovalsPage";
import { AuditTracesPage } from "@/pages/AuditTracesPage";
import { LoginPage } from "@/pages/LoginPage";
import { PluginsPage } from "@/pages/PluginsPage";
import { SkillsPage } from "@/pages/SkillsPage";

function OverviewPlaceholder() {
  return (
    <section className="rounded-lg border border-ds-hairline bg-ds-surface p-6">
      <h1 className="text-lg font-semibold text-ds-ink">运行总览（待接入 #16）</h1>
      <p className="mt-2 text-sm leading-relaxed text-ds-ink-faint">
        零假数据实算总览页将在 Issue #16 交付。当前可通过左侧分组导航直接访问插件中心、审批中心、审计回放与技能库。
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button asChild size="sm">
          <Link to="/plugins">前往插件中心</Link>
        </Button>
        <Button asChild variant="secondary" size="sm">
          <Link to="/approvals">查看审批中心</Link>
        </Button>
        <Button asChild variant="secondary" size="sm">
          <Link to="/audit-traces">查看审计回放</Link>
        </Button>
      </div>
    </section>
  );
}

export function App() {
  const [session, setSession] = useState<AuthSession | null>(() => loadSession());
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  const handleLoggedIn = useCallback((nextSession: AuthSession) => {
    setSession(nextSession);
    navigateRef.current("/plugins", { replace: true });
  }, []);

  const handleLogout = useCallback(() => {
    clearSession();
    setSession(null);
    navigateRef.current("/login", { replace: true });
  }, []);

  return (
    <Routes>
      <Route
        path="/login"
        element={
          session ? <Navigate to="/plugins" replace /> : <LoginPage onLoggedIn={handleLoggedIn} />
        }
      />
      <Route
        element={
          session ? (
            <Layout session={session} onLogout={handleLogout} />
          ) : (
            <Navigate to="/login" replace />
          )
        }
      >
        <Route path="/overview" element={<OverviewPlaceholder />} />
        <Route
          path="/plugins"
          element={
            session ? <PluginsPage session={session} onAuthExpired={handleLogout} /> : null
          }
        />
        <Route
          path="/skills"
          element={
            session ? <SkillsPage session={session} onAuthExpired={handleLogout} /> : null
          }
        />
        <Route
          path="/approvals"
          element={
            session ? <ApprovalsPage session={session} onAuthExpired={handleLogout} /> : null
          }
        />
        <Route
          path="/audit-traces"
          element={
            session ? <AuditTracesPage session={session} onAuthExpired={handleLogout} /> : null
          }
        />
      </Route>
      <Route path="*" element={<Navigate to={session ? "/plugins" : "/login"} replace />} />
    </Routes>
  );
}
