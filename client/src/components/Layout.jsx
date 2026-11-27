import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext.jsx';
import { client, isDemo } from '../api/index.js';

const NAV = [
  { to: '/', label: 'Dashboard', end: true },
  { to: '/orders', label: 'Orders' },
  { to: '/orders/new', label: 'New order' },
  { to: '/inventory', label: 'Inventory' },
  { to: '/products', label: 'Products' },
  { to: '/users', label: 'Users', roles: ['ADMIN'] },
];

export default function Layout() {
  const { user, logout, hasRole } = useAuth();
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark" aria-hidden>
            ◆
          </span>
          StockFlow
        </div>
        <nav>
          {NAV.filter((n) => !n.roles || hasRole(...n.roles)).map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="user-chip">
            <div className="avatar">{user.name[0]}</div>
            <div>
              <div className="user-name">{user.name}</div>
              <div className="muted small">{user.role}</div>
            </div>
          </div>
          <button type="button" className="btn btn-ghost full" onClick={logout}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="content">
        {isDemo && (
          <div className="banner banner-info">
            <span>
              <strong>Demo mode</strong> - data lives in your browser (GitHub Pages has no backend). Run the Node API to use MongoDB + Redis.
            </span>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                client.reset();
                window.location.reload();
              }}
            >
              Reset demo data
            </button>
          </div>
        )}
        <Outlet />
      </main>
    </div>
  );
}
