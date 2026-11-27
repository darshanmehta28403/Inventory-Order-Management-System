import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext.jsx';
import { ErrorBanner } from '../components/ui.jsx';
import { isDemo } from '../api/index.js';

const DEMO_ACCOUNTS = [
  ['admin@ims.local', 'Admin@12345', 'Admin'],
  ['manager@ims.local', 'Manager@12345', 'Manager'],
  ['staff@ims.local', 'Staff@12345', 'Staff'],
];

export default function LoginPage() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({ email: '', password: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to="/" replace />;

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(form.email, form.password);
      navigate('/');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap">
      <form className="card login-card" onSubmit={submit}>
        <div className="brand big">
          <span className="brand-mark" aria-hidden>
            ◆
          </span>
          StockFlow
        </div>
        <p className="muted">Inventory &amp; order management</p>
        <ErrorBanner error={error} />
        <label>
          Email
          <input type="email" autoComplete="username" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        </label>
        <label>
          Password
          <input type="password" autoComplete="current-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        </label>
        <button type="submit" className="btn btn-primary full" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <div className="demo-accounts">
          <div className="muted small">{isDemo ? 'Demo accounts' : 'Seeded accounts (npm run seed)'}</div>
          {DEMO_ACCOUNTS.map(([email, password, label]) => (
            <button key={email} type="button" className="chip" onClick={() => setForm({ email, password })}>
              {label}
            </button>
          ))}
        </div>
      </form>
    </div>
  );
}
