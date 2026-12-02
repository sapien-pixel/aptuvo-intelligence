import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { BRAND } from "@tributary/schema";
import { Panel } from "@/components/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { env } from "@/server/env";
import { getKeyConversion, trackEventNames } from "@/server/key-conversion";
import { listKeys } from "@/server/keys";
import { requireProjectAccess } from "@/server/projects";
import { CopyButton } from "@/components/copy-button";
import { FirstEvent } from "./first-event";
import { KeyConversionForm } from "./key-conversion-form";
import { KeysPanel } from "./keys-panel";
import { KEY_ENV, SDK_NOTE, installSnippet } from "./snippet";

export const metadata = { title: "Setup" };

export default function SetupPage({ params }: { params: Promise<{ projectId: string }> }) {
  return (
    <Suspense fallback={<SetupSkeleton />}>
      <Setup params={params} />
    </Suspense>
  );
}

function SetupSkeleton() {
  return (
    <div className="flex max-w-3xl flex-col gap-2.5">
      <Skeleton className="h-5 w-24" />
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-4">
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      ))}
    </div>
  );
}

const LINK = "rounded-sm text-accent underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent";

async function Setup({ params }: { params: Promise<{ projectId: string }> }) {
  await connection();
  const { projectId } = await params;
  const { canWrite, signedIn } = await requireProjectAccess(projectId);

  if (!canWrite) {
    return (
      <div className="flex max-w-3xl flex-col gap-2.5">
        <h1 className="text-[15px] font-semibold">Setup</h1>
        <Panel className="px-4 py-3 text-[13px]">
          <p>The sample project is read-only.</p>
          <p className="mt-2 text-text-muted">{SDK_NOTE}</p>
          {signedIn && (
            <p className="mt-2">
              <Link href="/projects" className={LINK}>
                Back to your projects
              </Link>
            </p>
          )}
        </Panel>
      </div>
    );
  }

  const [keys, conversion, names] = await Promise.all([
    listKeys(projectId),
    getKeyConversion(projectId),
    trackEventNames(projectId),
  ]);
  const snippet = installSnippet({ endpoint: env().BETTER_AUTH_URL, installCommand: true });

  return (
    <div className="flex max-w-3xl flex-col gap-2.5">
      <div>
        <h1 className="text-[15px] font-semibold">Setup</h1>
        <p className="mt-0.5 text-[13px] text-text-muted">Connect your app and tell {BRAND.name} what counts as success.</p>
      </div>
      <ol className="flex flex-col gap-5">
        <li>
          <h2 className="mb-2 text-[13px] font-medium">1. Create a key (it&apos;s shown once)</h2>
          <KeysPanel projectId={projectId} keys={keys} canWrite />
        </li>
        <li>
          <h2 className="mb-2 text-[13px] font-medium">2. Install and wire the SDK</h2>
          <Panel
            title={
              <span className="font-normal text-text-muted">
                Set <code className="font-mono text-text">{KEY_ENV}=&lt;your key&gt;</code> in your server&apos;s environment, then add:
              </span>
            }
            action={<CopyButton text={snippet} what="snippet" />}
          >
            <pre className="whitespace-pre-wrap break-words p-4 text-[13px] leading-5 text-text">
              <code className="font-mono">{snippet}</code>
            </pre>
            <p className="px-4 pb-3 text-xs text-text-muted">{SDK_NOTE}</p>
          </Panel>
        </li>
        <li>
          <h2 className="mb-2 text-[13px] font-medium">3. Send your first event</h2>
          <Panel>
            <FirstEvent projectId={projectId} />
          </Panel>
        </li>
        <li>
          <h2 className="mb-2 text-[13px] font-medium">4. Key conversion</h2>
          <Panel title={<span className="font-normal text-text-muted">The event that counts as success for your app.</span>}>
            <KeyConversionForm projectId={projectId} names={names} current={conversion.name} auto={conversion.auto} />
          </Panel>
        </li>
      </ol>
      <p className="text-xs text-text-muted">
        {BRAND.name} uses Claude to summarise each session&apos;s tool calls and infer what the user wanted.
      </p>
    </div>
  );
}
