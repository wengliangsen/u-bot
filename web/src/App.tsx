import { useCallback, useState } from "react";
import { Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { type AuthSession, clearSession, loadSession } from "./api/client";
import { Layout } from "./components/Layout";
import { ApprovalsPage } from "./pages/ApprovalsPage";
import { AuditTracesPage } from "./pages/AuditTracesPage";
import { LoginPage } from "./pages/LoginPage";
import { PluginsPage } from "./pages/PluginsPage";
import { SkillsPage } from "./pages/SkillsPage";

export function App() {
  const [session, setSession] = useState<AuthSession | null>(() => loadSession());
  const navigate = useNavigate();

  const handleLoggedIn = useCallback(
    (nextSession: AuthSession) => {
      setSession(nextSession);
      navigate("/plugins", { replace: true });
    },
    [navigate],
  );

  const handleLogout = useCallback(() => {
    clearSession();
    setSession(null);
    navigate("/login", { replace: true });
  }, [navigate]);

  return (
    <Routes>
      <Route
        path="/login"
        element={
          session ? <Navigate to="/plugins" replace /> : <LoginPage onLoggedIn={handleLoggedIn} />
        }
      />
      <Route
        path="/plugins"
        element={
          session ? (
            <Layout session={session} onLogout={handleLogout}>
              <PluginsPage session={session} onAuthExpired={handleLogout} />
            </Layout>
          ) : (
            <Navigate to="/login" replace />
          )
        }
      />
      <Route
        path="/skills"
        element={
          session ? (
            <Layout session={session} onLogout={handleLogout}>
              <SkillsPage session={session} onAuthExpired={handleLogout} />
            </Layout>
          ) : (
            <Navigate to="/login" replace />
          )
        }
      />
      <Route
        path="/approvals"
        element={
          session ? (
            <Layout session={session} onLogout={handleLogout}>
              <ApprovalsPage session={session} onAuthExpired={handleLogout} />
            </Layout>
          ) : (
            <Navigate to="/login" replace />
          )
        }
      />
      <Route
        path="/audit-traces"
        element={
          session ? (
            <Layout session={session} onLogout={handleLogout}>
              <AuditTracesPage session={session} onAuthExpired={handleLogout} />
            </Layout>
          ) : (
            <Navigate to="/login" replace />
          )
        }
      />
      <Route path="*" element={<Navigate to={session ? "/plugins" : "/login"} replace />} />
    </Routes>
  );
}
