import type { Metadata } from "next";
import { Onboarding } from "./onboarding";

export const metadata: Metadata = { title: "Set up" };

export default function Page() {
  return <Onboarding />;
}
