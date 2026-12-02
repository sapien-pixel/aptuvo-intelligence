import type { Metadata } from "next";
import Link from "next/link";
import { BRAND } from "@tributary/schema";
import { AuthCard } from "../auth-card";

export const metadata: Metadata = { title: `Check your email · ${BRAND.name}` };

export default function CheckEmailPage() {
  return (
    <AuthCard title="Check your email">
      <p className="text-[13px] text-text-muted">
        We sent you a sign-in link. It expires in 10 minutes and works once.
      </p>
      <p className="mt-4 text-[13px]">
        <Link href="/sign-in" className="rounded-sm font-medium text-accent underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent">
          Use a different email
        </Link>
      </p>
    </AuthCard>
  );
}
