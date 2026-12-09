import type { Metadata } from "next";
import { Suspense } from "react";
import { Verify } from "./verify";

export const metadata: Metadata = { title: "Signing in" };

export default function Page() {
  return (
    <Suspense>
      <Verify />
    </Suspense>
  );
}
