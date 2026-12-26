"use client";

import { useSyncExternalStore, type JSX } from "react";
import { formatDate } from "@/lib/ui/format";

/** The ISO string as UTC, explicitly labelled — never an unmarked wall clock. */
const utcLabel = (iso: string): string => `${iso.replace("T", " ").slice(0, 19)} UTC`;

/**
 * A timestamp in the reader's own timezone.
 *
 * Pages are server-rendered, so calling `toLocaleString` during render
 * would format in the SERVER's timezone and then disagree with the client's on
 * hydration. `useSyncExternalStore`'s server snapshot is the sanctioned way to
 * render something different before and after hydration — and the pre-hydration
 * value is an explicitly-labelled UTC one, so the cell is never a wall clock
 * that is silently wrong. `title` keeps the exact ISO instant one hover away,
 * which is what someone reconciling an audit entry against a payment needs.
 */
const subscribeNever = () => () => {};

export function Timestamp({ iso }: { iso: string | null }): JSX.Element {
  const hydrated = useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );
  if (!iso) return <>—</>;
  return (
    <time dateTime={iso} title={iso}>
      {hydrated ? formatDate(iso) : utcLabel(iso)}
    </time>
  );
}
