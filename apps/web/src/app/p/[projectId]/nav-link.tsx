"use client";

import { BarChart3, Filter, Home, List, Repeat, Settings, Sparkles, Target, Users } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const ICONS = {
  "": Home,
  overview: BarChart3,
  intents: Sparkles,
  funnels: Filter,
  retention: Repeat,
  conversions: Target,
  users: Users,
  sessions: List,
  setup: Settings,
} as const;

export function NavLink({
  href,
  icon,
  exact = false,
  children,
}: {
  href: string;
  icon: keyof typeof ICONS;
  exact?: boolean;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const current = pathname === href || (!exact && pathname.startsWith(`${href}/`));
  const Icon = ICONS[icon];
  return (
    <Link
      href={href}
      aria-current={current ? "page" : undefined}
      className={cn(
        "flex h-8 items-center gap-2 rounded-md px-2 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent",
        current ? "bg-panel-hover font-medium text-text" : "text-text-muted hover:bg-panel-hover hover:text-text",
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      {children}
    </Link>
  );
}
