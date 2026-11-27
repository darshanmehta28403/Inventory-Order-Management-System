import { useState } from 'react';
import { api } from '../api/index.js';
import { useAsync } from '../hooks/useAsync.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { ErrorBanner, Loading, Modal, Pagination, Empty } from '../components/ui.jsx';
import { dateTime } from '../lib/format.js';

function StockDialog({ mode, row, onClose, onDone }) {
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const base = { productId: row.product.id, warehouseId: row.warehouse.id, reason: reason || undefined };
      if (mode === 'receive') await api.inventory.receive({ ...base, quantity: parseInt(qty, 10) });
      else await api.inventory.adjust({ ...base, delta: parseInt(qty, 10) });
      onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`${mode === 'receive' ? 'Receive stock' : 'Adjust stock'} · ${row.product.sku} @ ${row.warehouse.code}`} onClose={onClose}>
      <form onSubmit={submit}>
        <p className="muted small">
          On hand {row.onHand} · reserved {row.reserved} · available {row.available}
        </p>
        <ErrorBanner error={error} />
        <label>
          {mode === 'receive' ? 'Quantity received' : 'Change (use negative numbers to remove)'}
          <input type="number" required autoFocus min={mode === 'receive' ? 1 : undefined} value={qty} onChange={(e) => setQty(e.target.value)} />
        </label>
        <label>
          {mode === 'receive' ? 'Reference (PO / GRN)' : 'Reason (required)'}
          <input required={mode === 'adjust'} minLength={mode === 'adjust' ? 3 : undefined} value={reason} onChange={(e) => setReason(e.target.value)} />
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

export default function InventoryPage() {
  const { hasRole } = useAuth();
  const [query, setQuery] = useState({ page: 1, limit: 20, lowStockOnly: false, search: '' });
  const [search, setSearch] = useState('');
  const [dialog, setDialog] = useState(null);
  const [historyFor, setHistoryFor] = useState(null);
  const list = useAsync(() => api.inventory.list({ ...query, lowStockOnly: query.lowStockOnly || undefined }), [query]);
  const history = useAsync(
    () => (historyFor ? api.inventory.movements({ productId: historyFor.product.id, warehouseId: historyFor.warehouse.id, limit: 15 }) : Promise.resolve(null)),
    [historyFor],
  );

  return (
    <div className="page">
      <header className="page-head">
        <h1>Inventory</h1>
      </header>
      <div className="toolbar">
        <label className="checkbox">
          <input type="checkbox" checked={query.lowStockOnly} onChange={(e) => setQuery({ ...query, page: 1, lowStockOnly: e.target.checked })} />
          Low stock only
        </label>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setQuery({ ...query, page: 1, search });
          }}
        >
          <input placeholder="Search SKU or name…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </form>
      </div>
      <ErrorBanner error={list.error} onRetry={list.reload} />
      {list.loading && !list.data ? (
        <Loading />
      ) : list.data?.data?.length ? (
        <div className="card flush">
          <table>
            <thead>
              <tr>
                <th>Product</th>
                <th>Warehouse</th>
                <th className="num">On hand</th>
                <th className="num">Reserved</th>
                <th className="num">Available</th>
                <th className="num">Reorder at</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((r) => (
                <tr key={r.id} className={r.isLowStock ? 'row-warn' : ''}>
                  <td>
                    <strong>{r.product.sku}</strong>
                    <div className="muted small">{r.product.name}</div>
                  </td>
                  <td>{r.warehouse.code}</td>
                  <td className="num">{r.onHand}</td>
                  <td className="num">{r.reserved}</td>
                  <td className={`num ${r.isLowStock ? 'danger-text' : ''}`}>
                    <strong>{r.available}</strong>
                  </td>
                  <td className="num">{r.product.reorderLevel}</td>
                  <td className="row-actions">
                    <button type="button" className="btn btn-ghost" onClick={() => setDialog({ mode: 'receive', row: r })}>
                      Receive
                    </button>
                    {hasRole('ADMIN', 'MANAGER') && (
                      <button type="button" className="btn btn-ghost" onClick={() => setDialog({ mode: 'adjust', row: r })}>
                        Adjust
                      </button>
                    )}
                    <button type="button" className="btn btn-ghost" onClick={() => setHistoryFor(r)}>
                      Ledger
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty>No inventory rows.</Empty>
      )}
      <Pagination meta={list.data?.meta} onPage={(page) => setQuery({ ...query, page })} />

      {dialog && (
        <StockDialog
          {...dialog}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            list.reload();
          }}
        />
      )}

      {historyFor && (
        <Modal title={`Stock ledger · ${historyFor.product.sku} @ ${historyFor.warehouse.code}`} onClose={() => setHistoryFor(null)}>
          {history.loading ? (
            <Loading />
          ) : (
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Type</th>
                  <th className="num">On hand Δ</th>
                  <th className="num">Reserved Δ</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                {history.data?.data?.map((m) => (
                  <tr key={m.id}>
                    <td className="small">{dateTime(m.createdAt)}</td>
                    <td>
                      <span className={`badge badge-move-${m.type.toLowerCase()}`}>{m.type}</span>
                    </td>
                    <td className="num">{m.onHandDelta || ''}</td>
                    <td className="num">{m.reservedDelta || ''}</td>
                    <td className="small muted">{m.reason || (m.refType === 'ORDER' ? 'order' : '')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Modal>
      )}
    </div>
  );
}
