import { CalendarDays, ChartNoAxesColumn, Inbox, ListChecks, Plug, Settings, Sun, type LucideIcon } from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

export const NAV: NavItem[] = [
  { href: "/", label: "Today", icon: Sun },
  { href: "/inbox", label: "Inbox", icon: Inbox },
  { href: "/calendar", label: "Calendar", icon: CalendarDays },
  { href: "/plan", label: "Plan", icon: ListChecks },
  { href: "/insights", label: "Insights", icon: ChartNoAxesColumn },
  { href: "/connections", label: "Connections", icon: Plug },
  { href: "/settings", label: "Settings", icon: Settings },
];

export const isActive = (pathname: string, href: string) => (href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`));

export const pageTitle = (pathname: string) => NAV.find((n) => isActive(pathname, n.href))?.label ?? "Jarvis";
