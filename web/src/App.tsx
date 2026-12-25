import { useCallback, useRef, useState } from "react";
import { Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { type AuthSession, clearSession, loadSession } from "@/api/client";
import { Layout } from "@/components/Layout";
import { ApprovalsPage } from "@/pages/ApprovalsPage";
import { AuditTracesPage } from "@/pages/AuditTracesPage";
import { LoginPage } from "@/pages/LoginPage";
import { OverviewPage } from "@/pages/OverviewPage";
import { PluginsPage } from "@/pages/PluginsPage";
import { SkillsPage } from "@/pages/SkillsPage";

export function App() {
  const [session, setSession] = useState<AuthSession | null>(() => loadSession());
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  const handleLoggedIn = useCallback((nextSession: AuthSession) => {
    setSession(nextSession);
    navigateRef.current("/overview", { replace: true });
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
          session ? <Navigate to="/overview" replace /> : <LoginPage onLoggedIn={handleLoggedIn} />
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
        <Route
          path="/overview"
          element={
            session ? <OverviewPage session={session} onAuthExpired={handleLogout} /> : null
          }
        />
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
      <Route path="*" element={<Navigate to={session ? "/overview" : "/login"} replace />} />
    </Routes>
  );
}
