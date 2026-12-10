"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { Toasts } from "@/components/ui/toasts";
import { ApiError } from "@/lib/api";
import { keepFocus } from "@/lib/focus";
import { startInstallSupport } from "@/lib/install";
import { onWorkspaceChange } from "@/lib/jarvis";
import { refreshWorkspace } from "@/lib/queries";
import { leave } from "@/lib/session";

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            // A 4xx will not get better by asking again.
            retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
          },
        },
      }),
  );

  useEffect(() => {
    onWorkspaceChange(() => refreshWorkspace(client));
    // The session ended (expired, or revoked from another device): leave with nothing kept in memory.
    const signedOut = () => {
      if (!window.location.pathname.startsWith("/login")) leave();
    };
    window.addEventListener("jarvis:signed-out", signedOut);
    return () => window.removeEventListener("jarvis:signed-out", signedOut);
  }, [client]);

  // When a control that holds the focus is removed (a confirmed card's buttons), keep the focus nearby.
  useEffect(() => keepFocus(), []);

  // Installable on a phone's home screen; the service worker never stores the owner's data.
  useEffect(() => startInstallSupport(), []);

  return (
    <QueryClientProvider client={client}>
      {children}
      <Toasts />
    </QueryClientProvider>
  );
}
