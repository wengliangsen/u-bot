import type { ReactNode } from "react";
import { NavLink } from "react-router-dom";
import type { AuthSession } from "../api/client";

interface LayoutProps {
  session: AuthSession;
  onLogout: () => void;
  children: ReactNode;
}

export function Layout({ session, onLogout, children }: LayoutProps) {
  return (
    <div className="app-layout">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-title">u-bot Ops Core</div>
          <div className="brand-sub">三权分立安全运维底座</div>
        </div>
        <nav className="sidebar-nav">
          <NavLink
            to="/plugins"
            className={({ isActive }) => (isActive ? "nav-link active" : "nav-link")}
          >
            Plugins 插件中心
          </NavLink>
          <NavLink
            to="/approvals"
            className={({ isActive }) => (isActive ? "nav-link active" : "nav-link")}
          >
            Approvals 审批中心
          </NavLink>
        </nav>
      </aside>
      <div className="main-col">
        <header className="topbar">
          <strong>运维控制台</strong>
          <div className="topbar-actor">
            <span>
              主体：<code>{session.actorId}</code>
            </span>
            <span className="badge badge-info">{session.role}</span>
            <button type="button" className="btn btn-secondary" onClick={onLogout}>
              退出登录
            </button>
          </div>
        </header>
        <main className="content">{children}</main>
      </div>
    </div>
  );
}
