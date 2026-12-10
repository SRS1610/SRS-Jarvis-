"use client";

import { useQueryClient } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Mark } from "@/components/shell/rail";
import { Button } from "@/components/ui/button";
import { api, ApiError } from "@/lib/api";

/** The page a sign-in link opens: trades the one-time token for a session. */
export function Verify() {
  const token = useSearchParams().get("token");
  const router = useRouter();
  const client = useQueryClient();
  const started = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token || started.current) return;
    started.current = true; // the token works once; never send it twice
    api("/auth/verify", { body: { token } })
      .then(() => {
        client.clear();
        router.replace("/");
      })
      .catch((e: unknown) =>
        // A link cut short in the email fails the server's format check; to the owner it is simply a link that does not work.
        setError(!(e instanceof ApiError) ? "The server could not be reached." : e.status === 422 ? "This sign-in link is invalid or has expired." : e.message),
      );
  }, [token, client, router]);

  const problem = token ? error : "This sign-in link is incomplete.";
  return (
    <main id="main" className="flex min-h-dvh flex-col items-center justify-center gap-5 px-6 text-center">
      <Mark size={56} />
      {problem ? (
        <>
          <div role="alert">
            <h1 className="text-xl font-semibold">That link did not work</h1>
            <p className="mt-1 max-w-sm text-sm text-fg-2">{problem} Sign-in links work once and expire after 15 minutes.</p>
          </div>
          <Button asChild variant="primary">
            <Link href="/login">Get a new link</Link>
          </Button>
        </>
      ) : (
        <p role="status" className="flex items-center gap-2 text-sm text-fg-2">
          <LoaderCircle size={16} className="animate-spin" aria-hidden />
          Signing you in…
        </p>
      )}
    </main>
  );
}
