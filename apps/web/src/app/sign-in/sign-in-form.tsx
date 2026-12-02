"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

type Props = { next: string; googleEnabled: boolean; googleFailed: boolean };

export function SignInForm({ next, googleEnabled, googleFailed }: Props) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(
    googleFailed ? "Google sign-in didn't complete. Please try again." : null,
  );

  async function sendLink(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    const { error } = await authClient.signIn.magicLink({ email, callbackURL: next });
    if (error) {
      setPending(false);
      setError("We couldn't send the link. Check the address and try again.");
      return;
    }
    router.push("/sign-in/check-email");
  }

  async function google() {
    setPending(true);
    setError(null);
    const { error } = await authClient.signIn.social({
      provider: "google",
      callbackURL: next,
      errorCallbackURL: "/sign-in?error=google",
    });
    if (error) {
      setPending(false);
      setError("Google sign-in didn't start. Please try again.");
    }
  }

  return (
    <div className="space-y-4">
      {googleEnabled && (
        <>
          <Button type="button" variant="outline" onClick={google} disabled={pending} className="w-full">
            Continue with Google
          </Button>
          <p className="text-center text-[11px] uppercase tracking-wide text-text-muted">or</p>
        </>
      )}
      <form onSubmit={sendLink} className="space-y-3">
        <label htmlFor="email" className="block text-xs font-medium text-text-muted">
          Email
        </label>
        <input
          id="email"
          name="email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@company.com"
          className="h-8 w-full rounded-md border border-border bg-bg px-3 text-[13px] text-text outline-none placeholder:text-text-faint focus-visible:ring-2 focus-visible:ring-accent"
        />
        <Button type="submit" disabled={pending} className="w-full">
          {pending ? "Sending…" : "Email me a sign-in link"}
        </Button>
      </form>
      {error && (
        <p role="alert" className="text-[13px] text-bad">
          {error}
        </p>
      )}
    </div>
  );
}
