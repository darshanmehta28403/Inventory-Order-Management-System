import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api/index.js';
import { useAsync } from '../hooks/useAsync.js';
import { ErrorBanner, Loading, Pagination, StatusBadge, Empty } from '../components/ui.jsx';
import { money, dateTime } from '../lib/format.js';

const STATUSES = ['', 'PENDING', 'CONFIRMED', 'SHIPPED', 'DELIVERED', 'CANCELLED'];

export default function OrdersPage() {
  const navigate = useNavigate();
  const [query, setQuery] = useState({ page: 1, limit: 15, status: '', search: '' });
  const [search, setSearch] = useState('');
  const { data, error, loading, reload } = useAsync(() => api.orders.list(query), [query]);

  return (
    <div className="page">
      <header className="page-head">
        <h1>Orders</h1>
        <Link to="/orders/new" className="btn btn-primary">
          + New order
        </Link>
      </header>

      <div className="toolbar">
        <div className="segmented">
          {STATUSES.map((s) => (
            <button key={s || 'all'} type="button" className={query.status === s ? 'active' : ''} onClick={() => setQuery({ ...query, page: 1, status: s })}>
              {s || 'All'}
            </button>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setQuery({ ...query, page: 1, search });
          }}
        >
          <input placeholder="Order #, customer…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </form>
      </div>

      <ErrorBanner error={error} onRetry={reload} />
      {loading && !data ? (
        <Loading />
      ) : data?.data?.length ? (
        <div className="card flush">
          <table className="clickable">
            <thead>
              <tr>
                <th>Order</th>
                <th>Customer</th>
                <th>Warehouse</th>
                <th>Status</th>
                <th className="num">Items</th>
                <th className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {data.data.map((o) => (
                <tr key={o.id} onClick={() => navigate(`/orders/${o.id}`)}>
                  <td>
                    <strong>{o.orderNumber}</strong>
                    <div className="muted small">{dateTime(o.createdAt)}</div>
                  </td>
                  <td>
                    {o.customer.name}
                    <div className="muted small">{o.customer.email}</div>
                  </td>
                  <td>{o.warehouse?.code}</td>
                  <td>
                    <StatusBadge status={o.status} />
                  </td>
                  <td className="num">{o.items.reduce((s, i) => s + i.quantity, 0)}</td>
                  <td className="num">{money(o.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty>No orders match these filters.</Empty>
      )}
      <Pagination meta={data?.meta} onPage={(page) => setQuery({ ...query, page })} />
    </div>
  );
}
