import { Link } from 'react-router-dom';
import { api } from '../api/index.js';
import { useAsync } from '../hooks/useAsync.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { ErrorBanner, Loading, Stat, StatusBadge, Empty } from '../components/ui.jsx';
import { money, dateTime } from '../lib/format.js';

function SalesChart({ rows }) {
  if (!rows?.length) return <Empty>No paid orders yet. Place and pay an order to see revenue here.</Empty>;
  const max = Math.max(...rows.map((r) => r.revenue), 1);
  return (
    <div className="bars" role="img" aria-label="Revenue by day">
      {rows.slice(-14).map((r) => (
        <div key={r.date} className="bar-col" title={`${r.date}: ${money(r.revenue)} (${r.orders} orders)`}>
          <div className="bar" style={{ height: `${Math.max(4, (r.revenue / max) * 100)}%` }} />
          <div className="bar-label">{r.date.slice(5)}</div>
        </div>
      ))}
    </div>
  );
}

export default function DashboardPage() {
  const { hasRole } = useAuth();
  const canSeeFinance = hasRole('ADMIN', 'MANAGER');
  const dash = useAsync(() => api.reports.dashboard(), []);
  const alerts = useAsync(() => api.reports.alerts(), []);
  const finance = useAsync(
    () =>
      canSeeFinance
        ? Promise.all([api.reports.salesByDay(), api.reports.topProducts({ limit: 5 }), api.reports.valuation()])
        : Promise.resolve(null),
    [canSeeFinance],
  );

  if (dash.loading && !dash.data) return <Loading />;
  if (dash.error) return <ErrorBanner error={dash.error} onRetry={dash.reload} />;
  const d = dash.data.data;
  const [sales, top, valuation] = finance.data ?? [];

  return (
    <div className="page">
      <header className="page-head">
        <h1>Dashboard</h1>
        <Link to="/orders/new" className="btn btn-primary">
          + New order
        </Link>
      </header>

      <section className="stats">
        <Stat label="Revenue (30 days)" value={money(d.revenue)} hint={`${d.paidOrders} paid orders`} />
        <Stat label="Awaiting payment" value={d.statusCounts.PENDING} hint="stock reserved" tone="warn" />
        <Stat label="To ship" value={d.statusCounts.CONFIRMED} />
        <Stat label="Low-stock alerts" value={d.openLowStockAlerts} tone={d.openLowStockAlerts ? 'danger' : undefined} />
      </section>

      <div className="grid-2">
        {canSeeFinance && (
          <section className="card">
            <h2>Revenue by day</h2>
            {finance.error ? <ErrorBanner error={finance.error} /> : <SalesChart rows={sales?.data} />}
          </section>
        )}
        <section className="card">
          <h2>Low-stock alerts</h2>
          {alerts.data?.data?.length ? (
            <table>
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Warehouse</th>
                  <th className="num">Available</th>
                  <th className="num">Reorder at</th>
                </tr>
              </thead>
              <tbody>
                {alerts.data.data.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <strong>{a.product?.sku}</strong> <span className="muted">{a.product?.name}</span>
                    </td>
                    <td>{a.warehouse?.code}</td>
                    <td className="num danger-text">{a.available}</td>
                    <td className="num">{a.reorderLevel}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty>All stock levels are healthy.</Empty>
          )}
        </section>
      </div>

      <div className="grid-2">
        <section className="card">
          <h2>Recent orders</h2>
          {d.recentOrders.length ? (
            <table>
              <tbody>
                {d.recentOrders.map((o) => (
                  <tr key={o.id}>
                    <td>
                      <Link to={`/orders/${o.id}`}>{o.orderNumber}</Link>
                      <div className="muted small">{dateTime(o.createdAt)}</div>
                    </td>
                    <td>{o.customer?.name}</td>
                    <td>
                      <StatusBadge status={o.status} />
                    </td>
                    <td className="num">{money(o.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty>No orders yet.</Empty>
          )}
        </section>
        {canSeeFinance && (
          <section className="card">
            <h2>Top products &amp; stock value</h2>
            {top?.data?.length ? (
              <ol className="ranked">
                {top.data.map((p) => (
                  <li key={p.productId}>
                    <span>
                      <strong>{p.sku}</strong> <span className="muted">{p.unitsSold} sold</span>
                    </span>
                    <span>{money(p.revenue)}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <Empty>No sales yet.</Empty>
            )}
            <div className="valuation">
              {valuation?.data?.map((w) => (
                <div key={w.warehouseId} className="valuation-row">
                  <span>
                    {w.code} <span className="muted small">{w.unitsOnHand} units</span>
                  </span>
                  <strong>{money(w.stockValue)}</strong>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
