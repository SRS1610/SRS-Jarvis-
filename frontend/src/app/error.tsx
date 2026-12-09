"use client";

import { Problem } from "@/components/shell/problem";

/** Sign-in, first-run setup or the app frame itself failed. */
export default function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <main id="main">
      <Problem error={error} retry={retry} fullPage />
    </main>
  );
}
