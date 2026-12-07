import { AdminNav } from "@/components/admin-nav";

export default function AdminLayout({ children }: LayoutProps<"/admin">) {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-6 py-16 md:flex-row md:gap-12">
      <nav aria-labelledby="admin-nav-label" className="md:w-44 md:shrink-0">
        <p
          id="admin-nav-label"
          className="mb-2 px-2.5 text-xs font-medium tracking-wider text-muted-foreground uppercase"
        >
          Admin
        </p>
        <AdminNav />
      </nav>
      <main className="flex min-w-0 flex-1 flex-col gap-6">{children}</main>
    </div>
  );
}
