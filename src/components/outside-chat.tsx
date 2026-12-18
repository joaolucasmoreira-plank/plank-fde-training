"use client";

import { useSelectedLayoutSegment } from "next/navigation";
import type { ReactNode } from "react";

/**
 * Shows its children on every page but /chat, which fills the screen: the
 * site's footer under it would make the page scroll as well as the messages.
 */
export function OutsideChat({ children }: { children: ReactNode }) {
  return useSelectedLayoutSegment() === "chat" ? null : children;
}
