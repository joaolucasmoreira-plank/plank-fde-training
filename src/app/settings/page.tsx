import type { Metadata } from "next";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { config } from "@/lib/config";

export const metadata: Metadata = {
  title: `Settings · ${config.name}`,
};

const { deployment } = config;

const rows: { label: string; value: string | null }[] = [
  { label: "Environment", value: config.environment },
  { label: "URL", value: deployment.url && `https://${deployment.url}` },
  { label: "Branch", value: deployment.branch },
  { label: "Commit", value: deployment.commitSha?.slice(0, 7) ?? null },
  { label: "Commit message", value: deployment.commitMessage },
];

export default function SettingsPage() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-6 py-16">
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>

      <Card>
        <CardHeader>
          <CardTitle>Deployment</CardTitle>
          <CardDescription>
            Where this copy of {config.name} is running.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-3">
            {rows.map(({ label, value }) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="font-mono break-all">
                  {value ?? (
                    <span className="text-muted-foreground">Not set</span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
    </main>
  );
}
