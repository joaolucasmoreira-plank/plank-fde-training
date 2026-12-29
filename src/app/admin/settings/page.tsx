import type { Metadata } from "next";
import { Suspense } from "react";

import { DeploymentCard } from "@/components/deployment-card";
import { RolesCard } from "@/components/roles-card";

export const metadata: Metadata = {
  title: "Settings",
  description: "What this deployment runs, and who holds each role.",
};

export default function SettingsPage() {
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <DeploymentCard />
        <RolesCard />
      </Suspense>
    </>
  );
}
