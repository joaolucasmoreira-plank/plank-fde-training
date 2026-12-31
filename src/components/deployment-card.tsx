import { customer } from "@/lib/customer";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { requireUser } from "@/lib/auth";
import { config, type Environment } from "@/lib/config";

const badgeVariant = {
  production: "default",
  preview: "secondary",
  development: "outline",
} as const satisfies Record<Environment, string>;

/**
 * The environment and commit this deployment runs. Admins only: which commit
 * runs tells an attacker which known bugs it has.
 */
export async function DeploymentCard() {
  await requireUser("/admin/settings", "admin");
  return (
    <Card>
      <CardHeader>
        <CardTitle>Deployment</CardTitle>
        <CardDescription>
          Where this copy of {customer.assistant} is running.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-[auto_1fr] items-center gap-x-6 gap-y-3">
          <dt className="text-muted-foreground">Environment</dt>
          <dd>
            <Badge variant={badgeVariant[config.environment]}>
              {config.environment}
            </Badge>
          </dd>
          <dt className="text-muted-foreground">Commit</dt>
          <dd className="font-mono">{config.commit}</dd>
        </dl>
      </CardContent>
    </Card>
  );
}
