import type { SVGProps } from "react";
export type IconName =
  | "Market"
  | "Portfolio"
  | "Leaderboard"
  | "Trades"
  | "Friends"
  | "Inbox"
  | "menu"
  | "collapse"
  | "expand"
  | "search"
  | "close";
const paths: Record<IconName, React.ReactNode> = {
  Market: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </>
  ),
  Portfolio: (
    <>
      <rect x="4" y="7" width="16" height="14" rx="2" />
      <path d="M8 7V4h8v3M4 12h16m-10 0v3h4v-3" />
    </>
  ),
  Leaderboard: (
    <path d="M8 4h8v5a4 4 0 0 1-8 0V4Zm4 9v6m-4 2h8M8 6H4v3a4 4 0 0 0 5 3m7-6h4v3a4 4 0 0 1-5 3" />
  ),
  Trades: <path d="M4 7h16m-4-4 4 4-4 4M20 17H4m4-4-4 4 4 4" />,
  Friends: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3 21v-3a6 6 0 0 1 12 0v3m1-16a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 5v2" />
    </>
  ),
  Inbox: <path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15L6 16Zm4 4.5a2.2 2.2 0 0 0 4 0" />,
  menu: <path d="M4 6h16M4 12h16M4 18h16" />,
  collapse: <path d="M5 4v16m13-14-6 6 6 6M12 12h9" />,
  expand: <path d="M5 4v16m7-14 6 6-6 6M8 12h10" />,
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 5 5" />
    </>
  ),
  close: <path d="m6 6 12 12M18 6 6 18" />,
};
export function Icon({
  name,
  ...props
}: SVGProps<SVGSVGElement> & { name: IconName }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {paths[name]}
    </svg>
  );
}
