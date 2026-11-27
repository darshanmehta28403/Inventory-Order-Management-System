import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/index.js';
import { useAsync } from '../hooks/useAsync.js';
import { ErrorBanner, Loading } from '../components/ui.jsx';
import { money, newIdempotencyKey } from '../lib/format.js';
import { computeTotals } from '@domain/pricing.js';

const TAX_RATE_BPS = 1800;

/**
 * IDEMPOTENCY ON THE CLIENT
 * One key per *logical* order attempt. It is regenerated whenever the cart or
 * customer changes, and REUSED when the same payload is re-submitted (double
 * click, timeout + retry). So a flaky network can never create two orders,
 * and a changed cart never trips the server's "key reused with different body" check.
 */
export default function NewOrderPage() {
  const navigate = useNavigate();
  const warehouses = useAsync(() => api.warehouses.list(), []);
  const [warehouseId, setWarehouseId] = useState('');
  const effectiveWarehouse = warehouseId || warehouses.data?.data?.[0]?.id || '';
  const stock = useAsync(
    () => (effectiveWarehouse ? api.inventory.list({ warehouseId: effectiveWarehouse, limit: 100 }) : Promise.resolve({ data: [] })),
    [effectiveWarehouse],
  );

  const [customer, setCustomer] = useState({ name: '', email: '' });
  const [cart, setCart] = useState({}); // productId -> qty
  const [notes, setNotes] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const keyRef = useRef(newIdempotencyKey());

  const changed = (fn) => (...args) => {
    keyRef.current = newIdempotencyKey();
    setError(null);
    fn(...args);
  };

  const rows = stock.data?.data ?? [];
  const lines = rows.filter((r) => cart[r.product.id] > 0).map((r) => ({ ...r, quantity: cart[r.product.id] }));
  const preview = useMemo(
    () => (lines.length ? computeTotals(lines.map((l) => ({ unitPrice: l.product.unitPrice, quantity: l.quantity })), TAX_RATE_BPS) : null),
    [lines],
  );

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api.orders.create(
        {
          warehouseId: effectiveWarehouse,
          customer,
          items: lines.map((l) => ({ productId: l.product.id, quantity: l.quantity })),
          ...(notes ? { notes } : {}),
        },
        keyRef.current,
      );
      navigate(`/orders/${res.data.id}`);
    } catch (err) {
      setError(err);
      if (err.code === 'INSUFFICIENT_STOCK') stock.reload(); // show fresh availability
    } finally {
      setBusy(false);
    }
  }

  if (warehouses.loading && !warehouses.data) return <Loading />;

  return (
    <div className="page">
      <header className="page-head">
        <h1>New order</h1>
      </header>
      <ErrorBanner error={warehouses.error || stock.error} />

      <form className="grid-2 align-start" onSubmit={submit}>
        <section className="card">
          <h2>Products</h2>
          <label>
            Ship from warehouse
            <select value={effectiveWarehouse} onChange={changed((e) => (setWarehouseId(e.target.value), setCart({})))}>
              {warehouses.data?.data?.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} · {w.name}
                </option>
              ))}
            </select>
          </label>
          {stock.loading && !stock.data ? (
            <Loading />
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th className="num">Price</th>
                  <th className="num">Available</th>
                  <th className="num">Qty</th>
                </tr>
              </thead>
              <tbody>
                {rows
                  .filter((r) => r.product.isActive !== false)
                  .map((r) => (
                    <tr key={r.id} className={r.available <= 0 ? 'disabled' : ''}>
                      <td>
                        <strong>{r.product.sku}</strong>
                        <div className="muted small">{r.product.name}</div>
                      </td>
                      <td className="num">{money(r.product.unitPrice)}</td>
                      <td className={`num ${r.isLowStock ? 'danger-text' : ''}`}>{r.available}</td>
                      <td className="num">
                        <input
                          className="qty"
                          type="number"
                          min={0}
                          max={r.available}
                          disabled={r.available <= 0}
                          value={cart[r.product.id] ?? ''}
                          onChange={changed((e) => setCart({ ...cart, [r.product.id]: Math.max(0, parseInt(e.target.value || '0', 10)) }))}
                        />
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="card sticky">
          <h2>Customer</h2>
          <label>
            Name
            <input required minLength={2} value={customer.name} onChange={changed((e) => setCustomer({ ...customer, name: e.target.value }))} />
          </label>
          <label>
            Email
            <input required type="email" value={customer.email} onChange={changed((e) => setCustomer({ ...customer, email: e.target.value }))} />
          </label>
          <label>
            Notes
            <textarea rows={2} value={notes} onChange={changed((e) => setNotes(e.target.value))} />
          </label>

          <h2>Summary</h2>
          {preview ? (
            <dl className="details">
              <dt>Subtotal</dt>
              <dd className="num">{money(preview.subtotal)}</dd>
              <dt>GST 18%</dt>
              <dd className="num">{money(preview.tax)}</dd>
              <dt>
                <strong>Total</strong>
              </dt>
              <dd className="num">
                <strong>{money(preview.total)}</strong>
              </dd>
            </dl>
          ) : (
            <p className="muted">Add quantities to build the order.</p>
          )}
          <p className="muted small">Prices are re-read on the server; this is a preview. Stock is reserved for 15 minutes until payment.</p>
          <ErrorBanner error={error} />
          <button type="submit" className="btn btn-primary full" disabled={busy || !lines.length}>
            {busy ? 'Placing order…' : 'Place order'}
          </button>
          <div className="muted tiny mono">Idempotency-Key: {keyRef.current.slice(0, 18)}…</div>
        </section>
      </form>
    </div>
  );
}
