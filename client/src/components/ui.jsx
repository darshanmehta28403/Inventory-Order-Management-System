import { describeError } from '../api/errors.js';

export function ErrorBanner({ error, onRetry }) {
  if (!error) return null;
  return (
    <div className="banner banner-error" role="alert">
      <span>
        {describeError(error)}
        {error.requestId && error.requestId !== 'demo' && <small className="muted"> · ref {error.requestId}</small>}
      </span>
      {onRetry && (
        <button type="button" className="btn btn-ghost" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

export const StatusBadge = ({ status }) => <span className={`badge badge-${status?.toLowerCase()}`}>{status}</span>;

export function Loading({ label = 'Loading…' }) {
  return <div className="loading">{label}</div>;
}

export function Empty({ children }) {
  return <div className="empty">{children}</div>;
}

export function Pagination({ meta, onPage }) {
  if (!meta || meta.total <= meta.limit) return null;
  const pages = Math.ceil(meta.total / meta.limit);
  return (
    <div className="pagination">
      <button type="button" className="btn btn-ghost" disabled={meta.page <= 1} onClick={() => onPage(meta.page - 1)}>
        ← Prev
      </button>
      <span className="muted">
        Page {meta.page} of {pages} · {meta.total} total
      </span>
      <button type="button" className="btn btn-ghost" disabled={meta.page >= pages} onClick={() => onPage(meta.page + 1)}>
        Next →
      </button>
    </div>
  );
}

export function Modal({ title, onClose, children }) {
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button type="button" className="btn btn-ghost" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Stat({ label, value, hint, tone }) {
  return (
    <div className={`stat ${tone ? `stat-${tone}` : ''}`}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {hint && <div className="stat-hint">{hint}</div>}
    </div>
  );
}
