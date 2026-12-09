import type { Metadata } from "next";
import { PlanScreen } from "./plan";

export const metadata: Metadata = { title: "Plan" };

export default function Page() {
  return <PlanScreen />;
}
