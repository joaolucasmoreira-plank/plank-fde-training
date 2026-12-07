import { config } from "@/lib/config";

export function SiteFooter() {
  return (
    <footer className="mt-auto border-t">
      <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-6 py-6 text-sm text-muted-foreground">
        <p>Work that runs itself.</p>
        <p>© {config.name} 2026</p>
      </div>
    </footer>
  );
}
