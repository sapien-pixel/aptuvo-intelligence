import type { Metadata } from "next";
import Link from "next/link";
import { BRAND } from "@tributary/schema";
import { AuthCard } from "../auth-card";

export const metadata: Metadata = { title: `Sign-in link expired · ${BRAND.name}` };

export default function SignInErrorPage() {
  return (
    <AuthCard title="Link not valid">
      <p className="text-[13px] text-text-muted">This sign-in link has expired or was already used.</p>
      <p className="mt-4 text-[13px]">
        <Link href="/sign-in" className="rounded-sm font-medium text-accent underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent">
          Send a new link
        </Link>
      </p>
    </AuthCard>
  );
}
