import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { config } from "@/lib/config";

const live = [
  {
    href: "/settings",
    isPage: true,
    title: "Settings",
    description:
      "See which deployment you're on: environment, URL, branch and commit.",
  },
  {
    href: "/api/health",
    // An API route, not a page: use a plain <a> so Next.js doesn't prefetch it.
    isPage: false,
    title: "Health check",
    description:
      "A JSON endpoint that answers on every request, so monitors can tell the app is up.",
  },
];

const cardLink =
  "rounded-xl transition-colors outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50";

export default function Home() {
  const commit = config.deployment.commitSha?.slice(0, 7);

  return (
    <div className="flex flex-1 flex-col">
      <header className="mx-auto flex w-full max-w-5xl items-center justify-between px-6 py-6">
        <span className="text-lg font-semibold tracking-tight">
          {config.name}
        </span>
        <nav>
          <Link
            href="/settings"
            className={buttonVariants({ variant: "ghost" })}
          >
            Settings
          </Link>
        </nav>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-20 px-6 py-16 sm:py-24">
        <section className="flex max-w-2xl flex-col gap-6">
          <p className="text-sm font-medium text-muted-foreground">
            Enterprise workflow platform
          </p>
          <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
            Your team&apos;s workflows, in one place.
          </h1>
          <p className="text-lg text-pretty text-muted-foreground">
            {config.name} is an enterprise workflow platform, built and shipped
            to production one step at a time.
          </p>
          <div className="flex flex-wrap gap-3">
            <Link
              href="/settings"
              className={buttonVariants({ size: "lg", className: "px-4" })}
            >
              View deployment
            </Link>
            <a
              href="/api/health"
              className={buttonVariants({
                size: "lg",
                variant: "outline",
                className: "px-4",
              })}
            >
              Health check
            </a>
          </div>
        </section>

        <section className="flex flex-col gap-6">
          <h2 className="text-xl font-semibold tracking-tight">Live now</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            {live.map(({ href, isPage, title, description }) => {
              const card = (
                <Card className="h-full bg-transparent">
                  <CardHeader>
                    <CardTitle>{title}</CardTitle>
                    <CardDescription>{description}</CardDescription>
                  </CardHeader>
                </Card>
              );
              return isPage ? (
                <Link key={href} href={href} className={cardLink}>
                  {card}
                </Link>
              ) : (
                <a key={href} href={href} className={cardLink}>
                  {card}
                </a>
              );
            })}
          </div>
        </section>
      </main>

      <footer className="mx-auto w-full max-w-5xl px-6 py-8 text-sm text-muted-foreground">
        {config.name} · {config.environment}
        {commit && <> · {commit}</>}
      </footer>
    </div>
  );
}
