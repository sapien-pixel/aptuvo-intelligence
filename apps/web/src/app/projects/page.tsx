import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { BRAND } from "@tributary/schema";
import { Chip } from "@/components/chip";
import { Table, Td, Th, Tr } from "@/components/data-table";
import { Panel } from "@/components/panel";
import { ThemeToggle } from "@/components/theme-toggle";
import { Skeleton } from "@/components/ui/skeleton";
import { getSession } from "@/server/auth";
import { listProjectsForUser } from "@/server/projects";
import { signOutAction } from "./actions";
import { NewProjectForm } from "./new-project-form";

export const metadata = { title: "Projects" };

export default function ProjectsPage() {
  return (
    <main className="mx-auto w-full max-w-2xl p-5 pt-8">
      <Suspense fallback={<ProjectsSkeleton />}>
        <Projects />
      </Suspense>
    </main>
  );
}

function ProjectsSkeleton() {
  return (
    <div className="flex flex-col gap-2.5">
      <Skeleton className="h-6 w-48" />
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-4">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-4 w-full" />
        ))}
      </div>
    </div>
  );
}

async function Projects() {
  await connection();
  const session = await getSession();
  if (!session) redirect("/sign-in?next=/projects");
  const list = await listProjectsForUser(session.user.id);

  return (
    <div className="flex flex-col gap-2.5">
      <div className="mb-2 flex items-center justify-between">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-wide text-text-muted">{BRAND.name}</p>
          <h1 className="text-[19px] font-semibold">Projects</h1>
        </div>
        <div className="flex items-center gap-1">
          <ThemeToggle />
          <form action={signOutAction}>
            <button
              type="submit"
              className="h-8 rounded-md px-2 text-[13px] text-text-muted outline-none hover:bg-panel-hover hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
            >
              Sign out
            </button>
          </form>
        </div>
      </div>
      <Panel>
        <Table>
          <caption className="sr-only">Your projects</caption>
          <thead>
            <tr>
              <Th>Name</Th>
              <Th align="right">
                <span className="sr-only">Kind</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {list.map((p) => (
              <Tr key={p.id} href={`/p/${encodeURIComponent(p.id)}`}>
                <Td rowHeader className="font-medium">
                  {p.name}
                </Td>
                <Td align="right" className="py-0">{p.isSample && <Chip>Sample</Chip>}</Td>
              </Tr>
            ))}
            {list.length === 0 && (
              <Tr>
                <Td colSpan={2} className="text-text-muted">
                  No projects yet.
                </Td>
              </Tr>
            )}
          </tbody>
        </Table>
      </Panel>
      <NewProjectForm />
    </div>
  );
}
