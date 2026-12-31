"use client";

import { cn } from "cn";
import { ChevronDown } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

import { buttonVariants } from "@/components/ui/button";

/**
 * The header's menu: a button with the person's name and level that opens
 * their links below it. A long name is cut, never the level. It's a <details>, so it opens and its links work without
 * JavaScript; with it, the menu also closes on a pick, a click outside,
 * Escape, and a move to another page.
 */
export function AccountMenu({
  name,
  level,
  title,
  children,
}: {
  name: string;
  level: string;
  title: string;
  children: React.ReactNode;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const pathname = usePathname();

  // The header stays put across pages, so a menu left open would follow.
  useEffect(() => {
    if (menu.current) menu.current.open = false;
  }, [pathname]);

  useEffect(() => {
    function onPointerDown(event: PointerEvent) {
      const details = menu.current;
      if (details?.open && !details.contains(event.target as Node)) {
        details.open = false;
      }
    }
    // A link to the page already open moves nowhere, so close on the click.
    function onClick(event: MouseEvent) {
      const details = menu.current;
      const link = (event.target as Element).closest?.("a");
      if (details?.open && link && details.contains(link)) {
        details.open = false;
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      const details = menu.current;
      if (event.key === "Escape" && details?.open) {
        details.open = false;
        details.querySelector("summary")?.focus();
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  return (
    <details ref={menu} className="group relative">
      <summary
        title={title}
        className={cn(
          buttonVariants({ variant: "ghost" }),
          "cursor-pointer list-none gap-1 px-2 sm:px-2.5 [&::-webkit-details-marker]:hidden",
        )}
      >
        <span className="max-w-28 truncate sm:max-w-40">{name}</span>
        <span>· {level}</span>
        <ChevronDown
          aria-hidden
          className="size-4 transition-transform group-open:rotate-180"
        />
      </summary>
      <div className="absolute right-0 z-50 mt-1 flex w-52 flex-col rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
        {children}
      </div>
    </details>
  );
}
