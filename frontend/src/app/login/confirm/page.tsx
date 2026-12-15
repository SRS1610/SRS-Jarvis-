import type { Metadata } from "next";
import { Suspense } from "react";
import { Confirm } from "./confirm";

export const metadata: Metadata = { title: "Confirm your account" };

export default function Page() {
  return (
    <Suspense>
      <Confirm />
    </Suspense>
  );
}
