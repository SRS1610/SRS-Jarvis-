import type { Metadata } from "next";
import { Inbox } from "./inbox";

export const metadata: Metadata = { title: "Inbox" };

export default function Page() {
  return <Inbox />;
}
