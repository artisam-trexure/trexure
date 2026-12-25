// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Sidebar } from "../Sidebar";

let pathname = "/";
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));

afterEach(() => {
  pathname = "/";
});

// vitest globals:false disables Testing Library's automatic cleanup.
afterEach(cleanup);

describe("Sidebar", () => {
  it("shows no badge on New Payment when new payments are enabled", () => {
    render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled />);
    expect(screen.queryByText("soon")).toBeNull();
  });

  it("badges New Payment with the in-progress tooltip when gated off (#32)", () => {
    render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled={false} />);
    const badge = screen.getByText("soon");
    expect(badge.getAttribute("title")).toBe("Shielded transfer contract — in progress");
    // The nav item still links to the explanatory page rather than disappearing.
    expect(screen.getByText("New Payment").closest("a")?.getAttribute("href")).toBe("/payments/new");
  });

  it("hides the Private Transfer link when the pool rail is disabled (default) (#65)", () => {
    render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled />);
    expect(screen.queryByText("Private Transfer")).toBeNull();
  });

  it("shows the Private Transfer link to /pool when the pool rail is enabled (#65)", () => {
    render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled poolRailEnabled />);
    expect(screen.getByText("Private Transfer").closest("a")?.getAttribute("href")).toBe("/pool");
  });

  it.each(["/pool/batch", "/pool/batches", "/pool/batches/b1"])("highlights Batch payments on %s", (path) => {
    pathname = path;
    render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled poolRailEnabled />);
    expect(screen.getByText("Batch payments").closest("a")?.className).toContain("font-bold");
    expect(screen.getByText("Private Transfer").closest("a")?.className).not.toContain("font-bold");
  });

  it("shows the ADMIN-only Reports link to /reports (#100)", () => {
    render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled />);
    expect(screen.getByText("Reports").closest("a")?.getAttribute("href")).toBe("/reports");
  });

  it("hides the Reports link from non-admin members (#100)", () => {
    render(<Sidebar username="member" role="VIEWER" newPaymentsEnabled />);
    expect(screen.queryByText("Reports")).toBeNull();
  });

  it("shows the ADMIN-only Treasury Yield link to /yield when yield is enabled (#166)", () => {
    render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled yieldEnabled />);
    expect(screen.getByText("Treasury Yield").closest("a")?.getAttribute("href")).toBe("/yield");
  });

  it("hides Treasury Yield when the flag is off (default) (#166)", () => {
    render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled />);
    expect(screen.queryByText("Treasury Yield")).toBeNull();
  });

  it("hides Treasury Yield from non-admin members even when enabled (#166)", () => {
    render(<Sidebar username="member" role="VIEWER" newPaymentsEnabled yieldEnabled />);
    expect(screen.queryByText("Treasury Yield")).toBeNull();
  });

  it("renders a logout control wired to the given action when provided (#115)", () => {
    const onLogout = vi.fn();
    render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled onLogout={onLogout} />);
    const button = screen.getByLabelText("Log out");
    // Progressive-enhancement: it's a real submit inside a form bound to the action.
    expect(button.getAttribute("type")).toBe("submit");
    expect(button.closest("form")).not.toBeNull();
  });

  it("omits the logout control when no action is supplied (#115)", () => {
    render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled />);
    expect(screen.queryByLabelText("Log out")).toBeNull();
  });

  it("renders a drawer close button only when onClose is supplied (#115)", () => {
    const { rerender } = render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled />);
    expect(screen.queryByLabelText("Close menu")).toBeNull();
    rerender(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled onClose={() => {}} />);
    expect(screen.getByLabelText("Close menu")).not.toBeNull();
  });
});

/**
 * Nav / IA restructure (#234). The product is payroll; the nav used to open
 * with Payments, Private Transfer and Treasury Yield and read as a crypto
 * treasury tool. These pin the new order, the Advanced section, and the rule
 * that no link appears that the current role cannot open.
 */
describe("Sidebar — People & Payroll IA (#234)", () => {
  /** Link labels in DOM order. Text nodes only — the icon and the badge are elements. */
  const labelsInOrder = () =>
    Array.from(document.querySelectorAll("nav a")).map((a) =>
      Array.from(a.childNodes)
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent ?? "")
        .join("")
        .trim(),
    );

  /**
   * A nav link by label. Scoped to `nav` on purpose: the footer renders the
   * ROLE_LABELS value, so a bare `getByText("Admin")` also matches an admin's
   * role badge.
   */
  const navLink = (label: string): HTMLAnchorElement | null =>
    (Array.from(document.querySelectorAll("nav a")).find((a) =>
      Array.from(a.childNodes)
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent ?? "")
        .join("")
        .trim() === label,
    ) as HTMLAnchorElement | undefined) ?? null;

  it("leads with People and Payroll, not with the crypto rails", () => {
    render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled poolRailEnabled yieldEnabled />);
    const labels = labelsInOrder();

    expect(labels.slice(0, 3)).toEqual(["Dashboard", "People", "Payroll"]);
    // The rails are still present — below the fold of the primary nav.
    expect(labels.indexOf("Private Transfer")).toBeGreaterThan(labels.indexOf("Payroll"));
  });

  it("shows no crypto-native terminology at the top level by default", () => {
    // Default deployment: both rails flagged off.
    render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled />);
    for (const word of ["Private Transfer", "Treasury Yield", "Batch payments", "Advanced"]) {
      expect(screen.queryByText(word)).toBeNull();
    }
  });

  it("collects the rails under a collapsed Advanced section when they are enabled", () => {
    render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled poolRailEnabled yieldEnabled />);

    const advanced = screen.getByText("Advanced").closest("details")!;
    expect(advanced.open).toBe(false);
    // Collapsed, not removed: the links are in the DOM and keep their hrefs.
    expect(screen.getByText("Private Transfer").closest("a")?.getAttribute("href")).toBe("/pool");
    expect(screen.getByText("Treasury Yield").closest("a")?.getAttribute("href")).toBe("/yield");
    expect(screen.getByText("Batch payments").closest("a")?.getAttribute("href")).toBe("/pool/batches");
  });

  it("opens Advanced when the current route is inside it", () => {
    pathname = "/yield";
    render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled poolRailEnabled yieldEnabled />);

    expect(screen.getByText("Advanced").closest("details")!.open).toBe(true);
    expect(screen.getByText("Treasury Yield").closest("a")?.getAttribute("aria-current")).toBe("page");
  });

  it("hides Advanced entirely when every rail inside it is unavailable", () => {
    // Yield is FINANCE-only, so an HR user with only the yield flag on has an
    // empty Advanced section — which should not render as an empty disclosure.
    render(<Sidebar username="hr" role="HR" newPaymentsEnabled yieldEnabled />);
    expect(screen.queryByText("Advanced")).toBeNull();
  });

  it("points Payroll at the run engine's own surface (#246)", () => {
    // Was /reports/payroll while the run engine had no UI. The register stays
    // reachable under Reports; the nav item is about running payroll.
    render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled />);
    expect(screen.getByText("Payroll").closest("a")?.getAttribute("href")).toBe("/payroll");
  });

  describe("role gating — no link the role cannot open", () => {
    it("hides Admin from a tenant ADMIN — /admin gates on isPlatformAdmin, not on role", () => {
      // Every self-signup is ADMIN of its own workspace, and `/admin` is the
      // PLATFORM console: `if (!user.isPlatformAdmin) notFound()`. Gating the
      // link on the tenant role showed it to every workspace owner and 404'd
      // all of them.
      render(<Sidebar username="owner" role="ADMIN" newPaymentsEnabled />);
      expect(navLink("Admin")).toBeNull();
    });

    it("shows Admin to a platform operator", () => {
      render(<Sidebar username="hq" role="ADMIN" isPlatformAdmin newPaymentsEnabled />);
      expect(navLink("Admin")?.getAttribute("href")).toBe("/admin");
    });

    it("shows Admin to a platform operator whose tenant role is not ADMIN", () => {
      // The two boundaries are independent, so the link must not also require
      // the tenant role.
      render(<Sidebar username="hq" role="VIEWER" isPlatformAdmin newPaymentsEnabled />);
      expect(navLink("Admin")).not.toBeNull();
    });

    it("HR sees People but not Payroll, Reports or Admin", () => {
      render(<Sidebar username="hr" role="HR" newPaymentsEnabled />);
      expect(screen.getByText("People")).not.toBeNull();
      for (const hidden of ["Payroll", "Reports", "Admin"]) {
        expect(navLink(hidden)).toBeNull();
      }
    });

    it("FINANCE sees Payroll and Reports but not People or Admin", () => {
      render(<Sidebar username="fin" role="FINANCE" newPaymentsEnabled />);
      expect(screen.getByText("Payroll")).not.toBeNull();
      expect(screen.getByText("Reports")).not.toBeNull();
      for (const hidden of ["People", "Admin"]) {
        expect(navLink(hidden)).toBeNull();
      }
    });

    it("VIEWER sees only the surfaces it can open", () => {
      render(<Sidebar username="viewer" role="VIEWER" newPaymentsEnabled poolRailEnabled yieldEnabled />);
      expect(labelsInOrder()).toEqual([
        "Dashboard",
        "Payments",
        "New Payment",
        "Settings",
        "Private Transfer",
        "Batch payments",
      ]);
    });
  });

  describe("active state", () => {
    it("highlights the parent for a nested route", () => {
      pathname = "/payments/pay_123";
      render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled />);
      expect(screen.getByText("Payments").closest("a")?.getAttribute("aria-current")).toBe("page");
    });

    it("highlights only the deepest match — /payments/new is not also Payments", () => {
      pathname = "/payments/new";
      render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled />);

      expect(screen.getByText("New Payment").closest("a")?.getAttribute("aria-current")).toBe("page");
      expect(screen.getByText("Payments").closest("a")?.getAttribute("aria-current")).toBeNull();
    });

    it("does not highlight Dashboard from an unrelated route", () => {
      pathname = "/employees";
      render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled />);
      expect(screen.getByText("Dashboard").closest("a")?.getAttribute("aria-current")).toBeNull();
      expect(screen.getByText("People").closest("a")?.getAttribute("aria-current")).toBe("page");
    });

    it("does not treat a sibling prefix as a nested route", () => {
      // /pool/batches must not light up /pool — a naive startsWith would.
      pathname = "/pool/batches";
      render(<Sidebar username="admin" role="ADMIN" newPaymentsEnabled poolRailEnabled />);

      expect(screen.getByText("Batch payments").closest("a")?.getAttribute("aria-current")).toBe("page");
      expect(screen.getByText("Private Transfer").closest("a")?.getAttribute("aria-current")).toBeNull();
    });
  });
});
