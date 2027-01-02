"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { JSX } from "react";
import type { Route } from "next";
import { Icon } from "@/components/ui/Icon";
import { Logo } from "@/components/ui/Logo";
import { hasRole, FINANCE_ROLES, HR_ROLES, ROLE_LABELS } from "@/lib/auth/roles";
import type { Role } from "@/lib/generated/prisma/client";

/**
 * Primary navigation (#234).
 *
 * The nav used to lead with Payments, Private Transfer and Treasury Yield, so
 * an HR or finance buyer opened the product and read it as a crypto treasury
 * tool. It is a payroll product. The capability did not change — the emphasis
 * did: People and Payroll come first, and the crypto-native surfaces move into
 * a collapsed **Advanced** section.
 *
 * Nothing is deleted. `/pool` and `/yield` stay reachable by direct URL and by
 * their existing feature flags; a demo that needs them still has them.
 *
 * The nav is declarative because the alternative was nine near-identical `Link`
 * blocks whose active-state classes had already drifted apart — two of them
 * compared `pathname` exactly while the rest used `startsWith`, so a nested
 * route lost its highlight depending on which link you were looking at.
 */

type Visibility = {
  role: Role;
  /**
   * The PLATFORM-operator flag, not a tenant role. Deliberately alongside
   * `role` rather than folded into it: `Role` is per-tenant (every self-signup
   * is ADMIN of its own workspace) and `isPlatformAdmin` is the operator
   * boundary that no signup or invitation can grant. Conflating them is what
   * put a 404 behind the Admin link.
   */
  isPlatformAdmin: boolean;
  newPaymentsEnabled: boolean;
  poolRailEnabled: boolean;
  yieldEnabled: boolean;
};

type NavItem = {
  /**
   * `Route`, not `string`: `typedRoutes` is on, so collecting the links into one
   * table is only worth it if the table is the thing that gets checked. A stale
   * path fails the build rather than at a click.
   */
  href: Route;
  label: string;
  icon: string;
  /** Roles that can open the destination. Absent = everyone signed in. */
  roles?: readonly Role[];
  /** Extra condition, for feature-flagged destinations. */
  when?: (v: Visibility) => boolean;
  /** Rendered as a "soon" pill — the link stays, and still explains itself. */
  badge?: (v: Visibility) => string | null;
};

/**
 * What a payroll buyer should see first. Payroll now points at `/payroll`, the
 * run engine's own surface (#232 built the lifecycle, #246 the UI); the payroll
 * register stays reachable under Reports.
 */
const PRIMARY: NavItem[] = [
  { href: "/", label: "Dashboard", icon: "dashboard" },
  { href: "/employees", label: "People", icon: "badge", roles: HR_ROLES },
  { href: "/payroll", label: "Payroll", icon: "payments", roles: FINANCE_ROLES },
  { href: "/payments", label: "Payments", icon: "swap_horiz" },
  {
    href: "/payments/new",
    label: "New Payment",
    icon: "add_circle",
    roles: FINANCE_ROLES,
    badge: (v) => (v.newPaymentsEnabled ? null : "soon"),
  },
  { href: "/reports", label: "Reports", icon: "summarize", roles: FINANCE_ROLES },
  { href: "/settings", label: "Settings", icon: "settings" },
  // `when`, not `roles`: /admin gates on `isPlatformAdmin`, which is not a
  // tenant role at all. Gating it on TEAM_ROLES (["ADMIN"]) showed the link to
  // every workspace owner and 404'd all of them.
  { href: "/admin", label: "Admin", icon: "shield_person", when: (v) => v.isPlatformAdmin },
];

/** The crypto-native rails. Same capability, no longer the headline. */
const ADVANCED: NavItem[] = [
  { href: "/pool", label: "Private Transfer", icon: "shield_lock", roles: FINANCE_ROLES, when: (v) => v.poolRailEnabled },
  { href: "/pool/batches", label: "Batch payments", icon: "groups", when: (v) => v.poolRailEnabled },
  {
    href: "/yield",
    label: "Treasury Yield",
    icon: "savings",
    roles: FINANCE_ROLES,
    when: (v) => v.yieldEnabled,
  },
];

const BADGE_TITLE: Partial<Record<Route, string>> = {
  "/payments/new": "Shielded transfer contract — in progress",
};

function visible(items: NavItem[], v: Visibility): NavItem[] {
  return items.filter(
    (item) => (!item.roles || hasRole({ role: v.role }, item.roles)) && (!item.when || item.when(v)),
  );
}

/**
 * `/` matches only itself; everything else matches its subtree, so
 * `/payments/pay_1` still highlights Payments.
 *
 * `/payments/new` is the exception in the other direction: it is its own nav
 * item AND a child of `/payments`, so a prefix match would light up both. The
 * deepest matching item wins, which is decided in `activeHref` rather than
 * here — a per-link `startsWith` cannot see its siblings.
 */
function activeHref(items: NavItem[], path: string): Route | null {
  // The new-batch form lives at /pool/batch, next to the list and not under it.
  const pathname = path === "/pool/batch" ? "/pool/batches" : path;
  const matches = items
    .map((i) => i.href)
    .filter((href) => (href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`)));
  return matches.sort((a, b) => b.length - a.length)[0] ?? null;
}

const linkCls = (active: boolean) =>
  `flex items-center gap-3 rounded-lg px-3 py-2.5 text-body-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
    active ? "bg-primary-container text-primary font-bold" : "text-on-surface-variant hover:bg-surface-container-low"
  }`;

function NavLink({
  item,
  active,
  visibility,
  onNavigate,
}: {
  item: NavItem;
  active: boolean;
  visibility: Visibility;
  onNavigate?: () => void;
}): JSX.Element {
  const badge = item.badge?.(visibility) ?? null;

  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={linkCls(active)}
    >
      <Icon name={item.icon} className="text-[20px]" />
      {item.label}
      {badge && (
        <span
          title={BADGE_TITLE[item.href]}
          className="ml-auto rounded-full border border-outline-variant px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest text-on-surface-variant/70"
        >
          {badge}
        </span>
      )}
    </Link>
  );
}

export function Sidebar({
  username,
  role,
  isPlatformAdmin = false,
  newPaymentsEnabled,
  poolRailEnabled = false,
  yieldEnabled = false,
  onNavigate,
  onClose,
  onLogout,
}: {
  username: string;
  role: Role;
  /** Platform-operator flag — NOT a tenant role. Gates the /admin console. */
  isPlatformAdmin?: boolean;
  newPaymentsEnabled: boolean;
  poolRailEnabled?: boolean;
  yieldEnabled?: boolean;
  /** Called when a nav link is followed — used to close the mobile drawer. */
  onNavigate?: () => void;
  /** When provided, renders a close (X) button in the header (mobile drawer). */
  onClose?: () => void;
  /** Server action wired to the footer logout form. Renders logout when set. */
  onLogout?: () => void | Promise<void>;
}): JSX.Element {
  const pathname = usePathname();
  const visibility: Visibility = { role, isPlatformAdmin, newPaymentsEnabled, poolRailEnabled, yieldEnabled };

  const primary = visible(PRIMARY, visibility);
  const advanced = visible(ADVANCED, visibility);

  const activePrimary = activeHref(primary, pathname);
  const activeAdvanced = activeHref(advanced, pathname);

  return (
    <aside className="w-64 h-full shrink-0 bg-surface border-r border-outline-variant flex flex-col">
      <div className="px-6 py-6 border-b border-outline-variant">
        <div className="flex items-center justify-between gap-3">
          <Logo />
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close menu"
              className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-on-surface-variant hover:bg-surface-container-low hover:text-on-surface md:hidden"
            >
              <Icon name="close" className="text-[22px]" />
            </button>
          )}
        </div>
        <p className="mt-1.5 text-label-mono uppercase tracking-widest font-bold text-primary/70">
          People &amp; Payroll
        </p>
      </div>

      <nav className="flex-1 overflow-y-auto trx-scroll px-3 py-4 flex flex-col gap-1">
        {primary.map((item) => (
          <NavLink
            key={item.href}
            item={item}
            active={item.href === activePrimary}
            visibility={visibility}
            onNavigate={onNavigate}
          />
        ))}

        {advanced.length > 0 && (
          // <details> rather than state: it collapses without JavaScript, the
          // summary is focusable and toggles on Enter for free, and it opens
          // itself when the current route is inside — nobody should have to
          // hunt for the page they are already on.
          //
          // One seam: React writes `open` only when the prop CHANGES, so
          // collapsing the section by hand while inside it and then navigating
          // to another item inside it leaves it collapsed (true → true writes
          // nothing). That reads as respecting the manual collapse, so it is
          // left alone rather than forced open on every render.
          <details className="mt-2 border-t border-outline-variant pt-2" open={activeAdvanced !== null}>
            <summary className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-label-mono uppercase tracking-widest font-bold text-on-surface-variant/70 hover:bg-surface-container-low focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 [&::-webkit-details-marker]:hidden">
              <Icon name="tune" className="text-[20px]" />
              Advanced
              <Icon name="expand_more" className="ml-auto text-[18px] transition-transform" />
            </summary>
            <div className="mt-1 flex flex-col gap-1">
              {advanced.map((item) => (
                <NavLink
                  key={item.href}
                  item={item}
                  active={item.href === activeAdvanced}
                  visibility={visibility}
                  onNavigate={onNavigate}
                />
              ))}
            </div>
          </details>
        )}
      </nav>

      <div className="px-4 py-4 border-t border-outline-variant flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-body-sm font-medium text-on-surface truncate">{username}</p>
          <p className="text-label-mono uppercase tracking-widest font-bold text-on-surface-variant/60">{ROLE_LABELS[role]}</p>
          <Link href="/privacy" onClick={onNavigate} className="text-body-sm text-primary underline underline-offset-2 hover:no-underline">
            Privacy
          </Link>
        </div>
        {onLogout && (
          <form action={onLogout}>
            <button
              type="submit"
              aria-label="Log out"
              title="Log out"
              className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-on-surface-variant hover:bg-surface-container-low hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              <Icon name="logout" className="text-[20px]" />
            </button>
          </form>
        )}
      </div>
    </aside>
  );
}
