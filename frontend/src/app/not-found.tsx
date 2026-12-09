import type { Metadata } from "next";
import Link from "next/link";
import { Mark } from "@/components/shell/rail";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: "Page not found" };

/** An address that leads nowhere. One way back, to the screen everything else is reachable from. */
export default function NotFound() {
  return (
    <main id="main" className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
      <Mark size={56} />
      <p className="label">Page not found</p>
      <h1 className="text-xl font-semibold">There is nothing at this address</h1>
      <p className="max-w-md text-sm text-fg-2">The link may be old or mistyped. Every part of Jarvis can be reached from Today.</p>
      <Button asChild variant="primary">
        <Link href="/">Go to Today</Link>
      </Button>
    </main>
  );
}
