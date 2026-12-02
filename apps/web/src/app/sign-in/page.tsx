import type { Metadata } from "next";
import { Suspense } from "react";
import { BRAND } from "@tributary/schema";
import { safeNext } from "@/lib/safe-next";
import { env } from "@/server/env";
import { AuthCard } from "./auth-card";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: `Sign in · ${BRAND.name}` };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function SignInPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <AuthCard title={`Sign in to ${BRAND.name}`}>
      <Suspense fallback={<div className="h-40" aria-busy="true" />}>
        <Form searchParams={searchParams} />
      </Suspense>
    </AuthCard>
  );
}

async function Form({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } = env();
  return (
    <SignInForm
      next={safeNext(params.next)}
      googleEnabled={Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET)}
      googleFailed={params.error === "google"}
    />
  );
}
