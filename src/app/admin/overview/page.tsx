import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Overview",
  description: "How requests are moving through WorkBot.",
};

export default function AdminOverviewPage() {
  return <h1 className="text-2xl font-semibold tracking-tight">Overview</h1>;
}
