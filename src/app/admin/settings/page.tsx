import type { Metadata } from "next";
import { Suspense } from "react";

import { DeploymentCard } from "@/components/deployment-card";

export const metadata: Metadata = {
  title: "Settings",
  description: "The environment and commit this deployment runs.",
};

export default function SettingsPage() {
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <DeploymentCard />
      </Suspense>
    </>
  );
}
