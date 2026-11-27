import { useState } from 'react';
import { api } from '../api/index.js';
import { useAsync } from '../hooks/useAsync.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { ErrorBanner, Loading, Modal, Pagination, Empty } from '../components/ui.jsx';
import { money, toMinor } from '../lib/format.js';

const EMPTY = { sku: '', name: '', category: '', price: '', reorderLevel: '10', description: '' };

function ProductForm({ product, onClose, onSaved }) {
  const [form, setForm] = useState(
    product
      ? { ...EMPTY, ...product, price: String(product.unitPrice / 100), reorderLevel: String(product.reorderLevel) }
      : EMPTY,
  );
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const body = {
        name: form.name,
        category: form.category || undefined,
        description: form.description || undefined,
        unitPrice: toMinor(form.price), // rupees in the form -> paise on the wire
        reorderLevel: parseInt(form.reorderLevel, 10),
      };
      if (product) await api.products.update(product.id, body);
      else await api.products.create({ ...body, sku: form.sku });
      onSaved();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={product ? `Edit ${product.sku}` : 'New product'} onClose={onClose}>
      <form onSubmit={submit}>
        <ErrorBanner error={error} />
        {!product && (
          <label>
            SKU
            <input required pattern="[A-Za-z0-9_\-]{2,40}" value={form.sku} onChange={set('sku')} />
          </label>
        )}
        <label>
          Name
          <input required minLength={2} value={form.name} onChange={set('name')} />
        </label>
        <div className="row-2">
          <label>
            Price (₹)
            <input required type="number" min="0" step="0.01" value={form.price} onChange={set('price')} />
          </label>
          <label>
            Reorder level
            <input required type="number" min="0" value={form.reorderLevel} onChange={set('reorderLevel')} />
          </label>
        </div>
        <label>
          Category
          <input value={form.category} onChange={set('category')} />
        </label>
        <label>
          Description
          <textarea rows={2} value={form.description} onChange={set('description')} />
        </label>
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}

export default function ProductsPage() {
  const { hasRole } = useAuth();
  const canEdit = hasRole('ADMIN', 'MANAGER');
  const [query, setQuery] = useState({ page: 1, limit: 20, search: '' });
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState(null); // null | 'new' | product
  const { data, error, loading, reload } = useAsync(() => api.products.list(query), [query]);

  async function toggleActive(p) {
    await api.products.update(p.id, { isActive: !p.isActive });
    reload();
  }

  return (
    <div className="page">
      <header className="page-head">
        <h1>Products</h1>
        {canEdit && (
          <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
            + New product
          </button>
        )}
      </header>
      <div className="toolbar">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setQuery({ ...query, page: 1, search });
          }}
        >
          <input placeholder="Search SKU or name…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </form>
      </div>
      <ErrorBanner error={error} onRetry={reload} />
      {loading && !data ? (
        <Loading />
      ) : data?.data?.length ? (
        <div className="card flush">
          <table>
            <thead>
              <tr>
                <th>SKU</th>
                <th>Name</th>
                <th>Category</th>
                <th className="num">Price</th>
                <th className="num">Reorder at</th>
                {canEdit && <th />}
              </tr>
            </thead>
            <tbody>
              {data.data.map((p) => (
                <tr key={p.id}>
                  <td>
                    <strong>{p.sku}</strong>
                  </td>
                  <td>{p.name}</td>
                  <td>{p.category}</td>
                  <td className="num">{money(p.unitPrice)}</td>
                  <td className="num">{p.reorderLevel}</td>
                  {canEdit && (
                    <td className="row-actions">
                      <button type="button" className="btn btn-ghost" onClick={() => setEditing(p)}>
                        Edit
                      </button>
                      <button type="button" className="btn btn-ghost" onClick={() => toggleActive(p)}>
                        Deactivate
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty>No products found.</Empty>
      )}
      <Pagination meta={data?.meta} onPage={(page) => setQuery({ ...query, page })} />
      {editing && (
        <ProductForm
          product={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
    </div>
  );
}
