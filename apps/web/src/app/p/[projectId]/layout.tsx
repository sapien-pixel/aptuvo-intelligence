import { ChevronsUpDown } from "lucide-react";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { BRAND } from "@tributary/schema";
import { getSession } from "@/server/auth";
import { listProjectsForUser, requireProjectAccess } from "@/server/projects";
import { signOutAction } from "../../projects/actions";
import { CommandMenu } from "@/components/command-menu";
import { commandItems, PAGES } from "@/components/command-items";
import { ThemeToggle } from "@/components/theme-toggle";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { listIntents } from "@/server/intents/store";
import { NavLink } from "./nav-link";
import { SampleBanner } from "./sample-banner";

// Lets the background work a page view starts (labelling, the Briefing) run past 10 s.
export const maxDuration = 60;

export default function ProjectLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  return (
    <Suspense fallback={<ShellSkeleton />}>
      <Shell params={params}>{children}</Shell>
    </Suspense>
  );
}

async function Shell({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  await connection();
  const { projectId } = await params;
  const { project, signedIn } = await requireProjectAccess(projectId);
  const session = await getSession();
  const [all, activeIntents] = await Promise.all([
    session ? listProjectsForUser(session.user.id) : Promise.resolve([]),
    listIntents(project.id),
  ]);
  const base = `/p/${encodeURIComponent(project.id)}`;

  const intents = activeIntents.map((i) => ({ id: i.id, label: i.label }));
  const items = commandItems({ base, projects: all, intents });

  return (
    <div className="flex min-h-screen flex-1 flex-col bg-bg text-text md:flex-row">
      <nav aria-label="Main" className="flex w-full shrink-0 flex-col gap-3 border-b border-border bg-panel p-3 md:w-[216px] md:border-r md:border-b-0">
        <p className="px-2 text-[15px] font-semibold">{BRAND.name}</p>
        {signedIn ? (
          <DropdownMenu>
            <DropdownMenuTrigger className="flex h-8 w-full items-center justify-between gap-2 rounded-md border border-border px-2 text-[13px] font-medium outline-none hover:bg-panel-hover focus-visible:ring-2 focus-visible:ring-accent">
              <span className="truncate">{project.name}</span>
              <ChevronsUpDown className="size-3.5 shrink-0 text-text-muted" aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-[192px]">
              {all.map((p) => (
                <DropdownMenuItem key={p.id} asChild>
                  <Link href={`/p/${encodeURIComponent(p.id)}`}>
                    {p.name}
                    {p.isSample ? " (sample)" : ""}
                  </Link>
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <Link href="/projects">All projects / new</Link>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <p className="flex h-8 items-center truncate rounded-md border border-border px-2 text-[13px] font-medium">
            Sample: Trip Planner
          </p>
        )}
        <CommandMenu items={items} base={base} />
        <ul className="-m-0.5 flex gap-0.5 overflow-x-auto p-0.5 md:flex-col md:overflow-visible">
          {PAGES.map(([path, label]) => (
            <li key={path} className="shrink-0">
              <NavLink href={path ? `${base}/${path}` : base} icon={path} exact={path === ""}>
                {label}
              </NavLink>
            </li>
          ))}
        </ul>
        <div className="mt-auto flex items-center justify-between">
          {signedIn ? (
            <form action={signOutAction}>
              <button
                type="submit"
                className="h-8 rounded-md px-2 text-[13px] text-text-muted outline-none hover:bg-panel-hover hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
              >
                Sign out
              </button>
            </form>
          ) : (
            <span className="px-2 text-[13px] text-text-muted">Read-only demo</span>
          )}
          <ThemeToggle />
        </div>
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        {project.isSample && <SampleBanner signedIn={signedIn} />}
        <main className="min-w-0 flex-1 p-5">{children}</main>
      </div>
    </div>
  );
}

function ShellSkeleton() {
  return (
    <div className="flex min-h-screen flex-1 flex-col bg-bg md:flex-row">
      <div className="flex w-full shrink-0 flex-col gap-3 border-b border-border bg-panel p-3 md:w-[216px] md:border-r md:border-b-0">
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
        {PAGES.map(([path]) => (
          <Skeleton key={path} className="h-8 w-full" />
        ))}
      </div>
      <div className="min-w-0 flex-1 p-5">
        <Skeleton className="h-6 w-48" />
      </div>
    </div>
  );
}
