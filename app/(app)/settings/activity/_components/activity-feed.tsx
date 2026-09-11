"use client";

import { useCallback, useRef, useState, useSyncExternalStore, type JSX } from "react";

import type { AuditEntryView } from "@/lib/audit/feed";
import { formatDate } from "@/lib/ui/format";
import { TableScroll } from "@/components/ui/TableScroll";
import { Hash } from "@/components/ui/Hash";

const th = "text-left text-label-mono uppercase tracking-widest font-bold text-on-surface-variant px-4 py-3";
const td = "px-4 py-3 text-body-sm text-on-surface";
const selectCls =
  "bg-surface border border-outline rounded-lg px-3 py-2 text-body-sm outline-none focus:border-primary";

/** The ISO string as UTC, explicitly labelled — never an unmarked wall clock. */
const utcLabel = (iso: string): string => `${iso.replace("T", " ").slice(0, 19)} UTC`;

/**
 * A timestamp in the reader's own timezone.
 *
 * The first page is server-rendered, so calling `toLocaleString` during render
 * would format in the SERVER's timezone and then disagree with the client's on
 * hydration. `useSyncExternalStore`'s server snapshot is the sanctioned way to
 * render something different before and after hydration — and the pre-hydration
 * value is an explicitly-labelled UTC one, so the cell is never a wall clock
 * that is silently wrong. `title` keeps the exact ISO instant one hover away,
 * which is what someone reconciling an audit entry against a payment needs.
 */
const subscribeNever = () => () => {};

function Timestamp({ iso }: { iso: string }): JSX.Element {
  const hydrated = useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );
  return (
    <time dateTime={iso} title={iso}>
      {hydrated ? formatDate(iso) : utcLabel(iso)}
    </time>
  );
}

/**
 * The feed itself. The first page is rendered on the server; filtering and
 * "load more" re-query `GET /api/audit`, which is the same tenant-scoped,
 * role-gated read.
 */
export function ActivityFeed({
  initialItems,
  initialCursor,
  actors,
  actions,
}: {
  initialItems: AuditEntryView[];
  initialCursor: string | null;
  actors: { id: string; username: string }[];
  actions: string[];
}): JSX.Element {
  const [items, setItems] = useState(initialItems);
  const [cursor, setCursor] = useState(initialCursor);
  const [actor, setActor] = useState("");
  const [action, setAction] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Changing a filter twice quickly starts two requests; without sequencing the
  // slower one can land last and paint a stale result over a fresh one.
  const requestSeq = useRef(0);

  const load = useCallback(
    async (next: { actor: string; action: string; cursor: string | null; append: boolean }) => {
      const seq = ++requestSeq.current;
      setBusy(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (next.actor) params.set("actor", next.actor);
        if (next.action) params.set("action", next.action);
        if (next.cursor) params.set("cursor", next.cursor);

        const res = await fetch(`/api/audit?${params.toString()}`);
        if (seq !== requestSeq.current) return; // superseded
        if (!res.ok) {
          setError("Could not load activity.");
          return;
        }
        const page = (await res.json()) as { items: AuditEntryView[]; nextCursor: string | null };
        if (seq !== requestSeq.current) return;
        setItems((prev) => (next.append ? [...prev, ...page.items] : page.items));
        setCursor(page.nextCursor);
      } catch {
        if (seq === requestSeq.current) setError("Network error.");
      } finally {
        if (seq === requestSeq.current) setBusy(false);
      }
    },
    [],
  );

  function onFilter(nextActor: string, nextAction: string) {
    setActor(nextActor);
    setAction(nextAction);
    void load({ actor: nextActor, action: nextAction, cursor: null, append: false });
  }

  return (
    <>
      <div className="flex flex-wrap gap-3">
        <select
          className={selectCls}
          aria-label="Filter by actor"
          value={actor}
          onChange={(e) => onFilter(e.target.value, action)}
        >
          <option value="">All actors</option>
          {actors.map((a) => (
            <option key={a.id} value={a.id}>{a.username}</option>
          ))}
        </select>
        <select
          className={selectCls}
          aria-label="Filter by action"
          value={action}
          onChange={(e) => onFilter(actor, e.target.value)}
        >
          <option value="">All actions</option>
          {actions.map((a) => (
            <option key={a} value={a}>{a}</option>
          ))}
        </select>
      </div>

      {error && <p className="text-body-sm text-error">{error}</p>}

      <section className="bg-surface border border-outline-variant rounded-xl shadow-xl shadow-black/5 overflow-hidden">
        <TableScroll>
          <table className="w-full border-collapse">
            <thead className="bg-surface-container-low border-b border-outline-variant">
              <tr>
                <th className={th}>When</th>
                <th className={th}>Who</th>
                <th className={th}>Action</th>
                <th className={th}>Target</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && (
                <tr><td className={`${td} text-on-surface-variant`} colSpan={4}>No activity recorded yet.</td></tr>
              )}
              {items.map((e) => (
                <tr key={e.id} className="border-b border-outline-variant last:border-0">
                  <td className={`${td} font-mono text-on-surface-variant whitespace-nowrap`}>
                    <Timestamp iso={e.createdAt} />
                  </td>
                  <td className={td}>{e.actor ?? <span className="text-on-surface-variant">system</span>}</td>
                  <td className={`${td} font-mono`}>{e.action}</td>
                  <td className={`${td} text-on-surface-variant`}>{e.target ? <Hash value={e.target} /> : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      </section>

      {cursor && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void load({ actor, action, cursor, append: true })}
          className="bg-surface border border-primary/20 text-primary rounded-lg font-bold px-6 py-2.5 hover:bg-primary hover:text-on-primary active:scale-95 transition-all disabled:opacity-50"
        >
          {busy ? "Loading…" : "Load more"}
        </button>
      )}
    </>
  );
}
