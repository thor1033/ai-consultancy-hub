// Shared navigation model for the shell. Icons are square-cornered stroke
// glyphs drawn from the brand's geometry (rectangle = data, circle = human,
// stacked rectangles = knowledge, portal = access) — not a SaaS icon set.

import { Mark } from "./Mark";

/**
 * The count beside Approvals: what is waiting on the person looking — their
 * own runs' writes plus anything a colleague sent them. Red, because it needs
 * an action; absent at zero, because a badge that always shows is noise.
 */
export function WaitingBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span
      className="mono ml-auto min-w-[1.25rem] bg-[var(--brand)] px-1.5 text-center text-[0.68rem] leading-[1.15rem] text-[var(--tk-paper)]"
      aria-label={`${count} waiting`}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

export interface NavItem {
  href: string;
  label: string;
  icon: React.ReactNode;
}

/** The icon for a navigation address; the labels and which items show are views.ts's. */
export function navIcon(href: string): React.ReactNode {
  return NAV.find((n) => n.href === href)?.icon ?? null;
}

const s = {
  width: 16,
  height: 16,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "square" as const,
  strokeLinejoin: "miter" as const,
};

export const NAV: NavItem[] = [
  {
    href: "/",
    label: "Overview",
    icon: (
      <svg {...s}>
        <rect x="3" y="3" width="7" height="9" />
        <rect x="14" y="3" width="7" height="5" />
        <rect x="14" y="12" width="7" height="9" />
        <rect x="3" y="16" width="7" height="5" />
      </svg>
    ),
  },
  {
    href: "/knowledge",
    label: "Knowledge",
    icon: (
      // Stacked rectangles: the brand's symbol for knowledge / documents.
      <svg {...s}>
        <rect x="3" y="13" width="14" height="8" />
        <path d="M6 13V9h14v8h-3" />
        <path d="M9 9V5h12v8" />
      </svg>
    ),
  },
  {
    href: "/agents",
    label: "Agents",
    icon: (
      // Human (circle) with the blue duplicate offset — here as a second outline.
      <svg {...s}>
        <circle cx="10" cy="10" r="5" />
        <path d="M14 7.5a5 5 0 0 1 0 5" />
        <path d="M3 21v-1a7 7 0 0 1 7-7h0a7 7 0 0 1 7 7v1" />
      </svg>
    ),
  },
  {
    href: "/decks",
    label: "Decks",
    icon: (
      // A screen on a stand: something you present.
      <svg {...s}>
        <rect x="3" y="4" width="18" height="12" />
        <path d="M12 16v4M8 20h8" />
      </svg>
    ),
  },
  {
    href: "/approvals",
    label: "Approvals",
    icon: (
      // A square with a tick inside: a decision a person makes.
      <svg {...s}>
        <rect x="3" y="3" width="18" height="18" />
        <path d="M7 12.5l3.5 3.5L17 9" />
      </svg>
    ),
  },
  {
    href: "/context",
    label: "Context",
    icon: (
      // A small network: nodes joined to a centre — what the agents hold.
      <svg {...s}>
        <rect x="10" y="10" width="4" height="4" />
        <rect x="3" y="4" width="3" height="3" />
        <rect x="18" y="4" width="3" height="3" />
        <rect x="3" y="17" width="3" height="3" />
        <rect x="18" y="17" width="3" height="3" />
        <path d="M6 6.5l4 4M18 6.5l-4 4M6 17.5l4-4M18 17.5l-4-4" />
      </svg>
    ),
  },
  {
    href: "/mcp",
    label: "MCP servers",
    icon: (
      <svg {...s}>
        <rect x="3" y="4" width="18" height="6" />
        <rect x="3" y="14" width="18" height="6" />
        <path d="M7 7h.01M7 17h.01" />
      </svg>
    ),
  },
  {
    href: "/settings",
    label: "Settings",
    icon: (
      // Three sliders: how the hub looks to you.
      <svg {...s}>
        <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" />
        <rect x="14" y="4" width="4" height="4" />
        <rect x="8" y="10" width="4" height="4" />
        <rect x="16" y="16" width="4" height="4" />
      </svg>
    ),
  },
  {
    href: "/admin",
    label: "Control plane",
    icon: (
      // Portal / arch: access.
      <svg {...s}>
        <path d="M4 21V11a8 8 0 0 1 16 0v10" />
        <path d="M4 21h16" />
        <path d="M9 21v-6h6v6" />
      </svg>
    ),
  },
];

export function isActive(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname.startsWith(href);
}

/**
 * The brand lockup for the product: the mark, the typographic wordmark, a
 * rule, and the product name ("Hub"). "AI hub: 14px mark-red beside the product name"
 * (Teqneo Design System v1). The mark lives in ./Mark, traced from the system's
 * own logo page until the master vector is supplied.
 */
export function Wordmark({ mark = true, product = "Hub" }: { mark?: boolean; product?: string }) {
  return (
    <span className="flex items-center gap-2 whitespace-nowrap text-[var(--text)]">
      {mark && <Mark size={14} />}
      <span className="wordmark">Teqneo</span>
      {/* The system's 40px rule is a slide-frame measure; beside the mark it
          would push the product name out of the 15rem rail, so it shortens. */}
      <span className="wordmark-rule" style={mark ? { width: 24 } : undefined} aria-hidden />
      <span className="text-[0.8rem] font-medium text-[var(--text-soft)]">{product}</span>
    </span>
  );
}
