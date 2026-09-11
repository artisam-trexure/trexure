import type { JSX, ReactNode } from "react";

/**
 * Horizontal scroll container for data tables.
 *
 * Cards clip their rounded corners with `overflow-hidden`, which also clips any
 * table wider than the viewport and makes the trailing columns unreachable on
 * a phone. Nest the table in this wrapper instead so the table scrolls inside
 * the card while the page itself never scrolls horizontally.
 */
export function TableScroll({ children, className = "" }: { children: ReactNode; className?: string }): JSX.Element {
  return <div className={`overflow-x-auto trx-scroll ${className}`.trim()}>{children}</div>;
}
