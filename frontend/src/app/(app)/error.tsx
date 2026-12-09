"use client";

import { Problem } from "@/components/shell/problem";

/** A screen inside the app failed: the rail, the dock and Jarvis stay, only the screen is replaced. */
export default function ScreenError({ error, retry }: { error: unknown; retry: () => void }) {
  return <Problem error={error} retry={retry} />;
}
