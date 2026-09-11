"use client";

import { useState, type JSX } from "react";
import { Icon } from "@/components/ui/Icon";
import { truncateHash } from "@/lib/ui/format";

/**
 * Renders an unbreakable identifier — a Stellar address (56 chars), tx hash
 * (64), commitment/proofHash (`0x` + 64), API key, note — without letting it
 * force its container wider than a phone.
 *
 * Default: middle-truncate (`GA6N25…IBI3P6CQ`) with the full value in `title`.
 * `full`: show the whole value, `break-all` so it wraps instead of overflowing
 * (receipts, disclosure/verify pages — places the entire value must be visible).
 * `copy`: an inline copy affordance that always copies the COMPLETE value, never
 * the ellipsised one.
 *
 * Only ASCII identifier-shaped values (`[A-Za-z0-9_.:-]`) are ever truncated.
 * Prose, names, and decoy/mask strings like `••••••••` are not identifiers and
 * render untouched.
 */
export function Hash({
  value,
  full = false,
  copy = false,
  head = 8,
  tail = 6,
  className = "",
}: {
  value: string;
  full?: boolean;
  copy?: boolean;
  head?: number;
  tail?: number;
  className?: string;
}): JSX.Element {
  const [copied, setCopied] = useState(false);
  const isIdentifier = /^[\w.:-]+$/.test(value);
  const shown = full || !isIdentifier ? value : truncateHash(value, head, tail);
  const truncated = shown !== value;

  async function onCopy() {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <span className={`inline-flex min-w-0 max-w-full items-center gap-1.5 ${className}`.trim()}>
      <span
        title={truncated ? value : undefined}
        className={`font-mono min-w-0 ${full || !isIdentifier ? "break-all" : "whitespace-nowrap"}`}
        data-full-value={truncated ? value : undefined}
      >
        {shown}
      </span>
      {copy && (
        <button
          type="button"
          onClick={onCopy}
          aria-label={copied ? "Copied" : "Copy full value"}
          title={copied ? "Copied" : "Copy full value"}
          className="inline-flex shrink-0 items-center rounded p-0.5 text-on-surface-variant/70 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          <Icon name={copied ? "check" : "content_copy"} className="text-[14px]" />
        </button>
      )}
    </span>
  );
}
