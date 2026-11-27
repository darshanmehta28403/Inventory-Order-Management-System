import { useState } from 'react';
import { api } from '../api/index.js';
import { useAsync } from '../hooks/useAsync.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { ErrorBanner, Loading, Modal } from '../components/ui.jsx';

const ROLES = ['ADMIN', 'MANAGER', 'STAFF'];

export default function UsersPage() {
  const { user: me } = useAuth();
  const { data, error, loading, reload } = useAsync(() => api.users.list({ limit: 100 }), []);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'STAFF' });
  const [formError, setFormError] = useState(null);
  const [rowError, setRowError] = useState(null);

  async function create(e) {
    e.preventDefault();
    try {
      await api.users.create(form);
      setCreating(false);
      setForm({ name: '', email: '', password: '', role: 'STAFF' });
      reload();
    } catch (err) {
      setFormError(err);
    }
  }

  async function update(u, changes) {
    setRowError(null);
    try {
      await api.users.update(u.id, changes);
      reload();
    } catch (err) {
      setRowError(err);
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <h1>Users</h1>
        <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
          + New user
        </button>
      </header>
      <ErrorBanner error={error || rowError} onRetry={error ? reload : undefined} />
      {loading && !data ? (
        <Loading />
      ) : (
        <div className="card flush">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Role</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data?.data?.map((u) => (
                <tr key={u.id}>
                  <td>{u.name}</td>
                  <td>{u.email}</td>
                  <td>
                    <select value={u.role} disabled={u.id === me.id} onChange={(e) => update(u, { role: e.target.value })}>
                      {ROLES.map((r) => (
                        <option key={r}>{r}</option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <button type="button" className="btn btn-ghost" disabled={u.id === me.id} onClick={() => update(u, { isActive: !u.isActive })}>
                      {u.isActive ? 'Active · disable' : 'Disabled · enable'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creating && (
        <Modal title="New user" onClose={() => setCreating(false)}>
          <form onSubmit={create}>
            <ErrorBanner error={formError} />
            <label>
              Name
              <input required minLength={2} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label>
              Email
              <input required type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </label>
            <label>
              Temporary password (8+ chars, letter and number)
              <input required minLength={8} type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            </label>
            <label>
              Role
              <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                {ROLES.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setCreating(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Create
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
