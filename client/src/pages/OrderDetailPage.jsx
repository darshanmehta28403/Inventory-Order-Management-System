import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api/index.js';
import { useAsync } from '../hooks/useAsync.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { ErrorBanner, Loading, Modal, StatusBadge } from '../components/ui.jsx';
import { money, dateTime, timeLeft } from '../lib/format.js';

const ACTION_LABELS = { pay: 'Record payment', ship: 'Mark shipped', deliver: 'Mark delivered', cancel: 'Cancel order' };

function Countdown({ until }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  return <span>{timeLeft(until)}</span>;
}

export default function OrderDetailPage() {
  const { id } = useParams();
  const { hasRole } = useAuth();
  const { data, error, loading, reload } = useAsync(() => api.orders.get(id), [id]);
  const [dialog, setDialog] = useState(null); // 'pay' | 'cancel'
  const [input, setInput] = useState('');
  const [actionError, setActionError] = useState(null);
  const [busy, setBusy] = useState(false);

  if (loading && !data) return <Loading />;
  if (error) return <ErrorBanner error={error} onRetry={reload} />;
  const order = data.data;

  async function run(action, body) {
    setBusy(true);
    setActionError(null);
    try {
      await api.orders.act(order.id, action, body);
      setDialog(null);
      setInput('');
      await reload();
    } catch (err) {
      setActionError(err);
    } finally {
      setBusy(false);
    }
  }

  const visibleActions = order.allowedActions.filter(
    (a) => !(a === 'cancel' && order.status === 'CONFIRMED' && !hasRole('ADMIN', 'MANAGER')),
  );

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <Link to="/orders" className="muted small">
            ← Orders
          </Link>
          <h1>
            {order.orderNumber} <StatusBadge status={order.status} />
          </h1>
        </div>
        <div className="actions">
          {visibleActions.map((a) => (
            <button
              key={a}
              type="button"
              className={`btn ${a === 'cancel' ? 'btn-danger' : 'btn-primary'}`}
              disabled={busy}
              onClick={() => (a === 'pay' || a === 'cancel' ? setDialog(a) : run(a))}
            >
              {ACTION_LABELS[a]}
            </button>
          ))}
        </div>
      </header>

      <ErrorBanner error={actionError} />
      {order.status === 'PENDING' && order.expiresAt && (
        <div className="banner banner-warn">
          Stock is reserved. Unpaid orders are cancelled automatically - payment window closes in <Countdown until={order.expiresAt} />.
        </div>
      )}

      <div className="grid-2">
        <section className="card">
          <h2>Items</h2>
          <table>
            <thead>
              <tr>
                <th>Product</th>
                <th className="num">Price</th>
                <th className="num">Qty</th>
                <th className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {order.items.map((i) => (
                <tr key={i.sku}>
                  <td>
                    <strong>{i.sku}</strong> <span className="muted">{i.name}</span>
                  </td>
                  <td className="num">{money(i.unitPrice)}</td>
                  <td className="num">{i.quantity}</td>
                  <td className="num">{money(i.lineTotal)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3}>Subtotal</td>
                <td className="num">{money(order.subtotal)}</td>
              </tr>
              <tr>
                <td colSpan={3}>GST 18%</td>
                <td className="num">{money(order.tax)}</td>
              </tr>
              <tr className="total-row">
                <td colSpan={3}>Total</td>
                <td className="num">{money(order.total)}</td>
              </tr>
            </tfoot>
          </table>
        </section>

        <section className="card">
          <h2>Details</h2>
          <dl className="details">
            <dt>Customer</dt>
            <dd>
              {order.customer.name} · {order.customer.email}
            </dd>
            <dt>Warehouse</dt>
            <dd>
              {order.warehouse?.code} {order.warehouse?.name}
            </dd>
            <dt>Created</dt>
            <dd>
              {dateTime(order.createdAt)} by {order.createdBy?.name ?? '—'}
            </dd>
            {order.payment?.reference && (
              <>
                <dt>Payment</dt>
                <dd>
                  {order.payment.reference} · {dateTime(order.payment.paidAt)}
                </dd>
              </>
            )}
            {order.notes && (
              <>
                <dt>Notes</dt>
                <dd>{order.notes}</dd>
              </>
            )}
          </dl>
          <h2>History</h2>
          <ol className="timeline">
            {(order.statusHistory ?? []).map((h, idx) => (
              <li key={idx}>
                <StatusBadge status={h.to} />
                <span className="muted small">
                  {dateTime(h.at)} · {h.by?.name ?? 'system'}
                  {h.reason ? ` · ${h.reason}` : ''}
                </span>
              </li>
            ))}
          </ol>
        </section>
      </div>

      {dialog && (
        <Modal title={dialog === 'pay' ? 'Record payment' : 'Cancel order'} onClose={() => setDialog(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run(dialog, dialog === 'pay' ? { paymentReference: input } : { reason: input });
            }}
          >
            <label>
              {dialog === 'pay' ? 'Payment reference (UPI / transaction id)' : 'Reason'}
              <input autoFocus required minLength={3} value={input} onChange={(e) => setInput(e.target.value)} />
            </label>
            {dialog === 'cancel' && <p className="muted small">Reserved stock will be released back to the warehouse.</p>}
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setDialog(null)}>
                Back
              </button>
              <button type="submit" className={`btn ${dialog === 'cancel' ? 'btn-danger' : 'btn-primary'}`} disabled={busy}>
                Confirm
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
