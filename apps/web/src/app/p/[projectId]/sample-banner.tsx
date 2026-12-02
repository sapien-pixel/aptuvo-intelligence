import Link from "next/link";

export function SampleBanner({ signedIn }: { signedIn: boolean }) {
  return (
    <div role="status" className="border-b border-border bg-warn/10 px-5 py-1.5 text-xs text-text">
      You&apos;re exploring sample data. Nothing here is real.{" "}
      {signedIn ? (
        <Link href="/projects" className="font-medium text-text underline underline-offset-2">
          Create a project
        </Link>
      ) : null}
    </div>
  );
}
