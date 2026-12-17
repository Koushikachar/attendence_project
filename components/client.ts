'use client';
import {useState,useCallback,useEffect} from 'react';
class ApiError extends Error { status: number; constructor(message: string, status: number) { super(message); this.status = status; } }
export const msgOf = (e: unknown) => e instanceof Error ? e.message : String(e);
export async function api<T = { ok: true }>(path: string, body?: unknown): Promise<T> {
  const r = await fetch('/api/' + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new ApiError(j.error || 'error', r.status);
  return j;
}
/** Loads `path` now and whenever it changes; a null path loads nothing. */
export function useData<T>(path: string | null): [data: T | null, reload: () => Promise<void>, error: string] {
  const [d, setD] = useState<T | null>(null);
  const [err, setErr] = useState('');
  const load = useCallback(() => !path ? Promise.resolve() : api<T>(path).then(x => { setD(x); setErr(''); }).catch(e => setErr(msgOf(e))), [path]);
  useEffect(() => {
    load();
    window.addEventListener('work-update',load);
    return ()=>window.removeEventListener('work-update',load);
  }, [load]);
  return [d, load, err];
}
