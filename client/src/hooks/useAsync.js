import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Minimal data-fetching hook: { data, error, loading, reload }.
 * Ignores responses that arrive after the component unmounted or after a newer
 * request started (prevents stale data overwriting fresh data).
 *
 * Alternative considered: TanStack Query (caching, background refetch, dedupe).
 * Worth it for a large app; for ~8 screens this 30-line hook is enough and
 * keeps the dependency list honest.
 */
export function useAsync(fn, deps = []) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const callId = useRef(0);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(fn, deps);

  const reload = useCallback(async () => {
    const id = ++callId.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await run();
      if (id === callId.current) setState({ data, error: null, loading: false });
    } catch (error) {
      if (id === callId.current) setState((s) => ({ ...s, error, loading: false }));
    }
  }, [run]);

  useEffect(() => {
    reload();
    return () => {
      callId.current += 1;
    };
  }, [reload]);

  return { ...state, reload };
}
