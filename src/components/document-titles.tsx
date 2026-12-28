"use client";

import { createContext, type ReactNode } from "react";

import type { DocumentTitles } from "@/lib/source-links";

/** The documents the replies in a chat may link to. None outside a DocumentTitlesProvider. */
export const DocumentTitlesContext = createContext<DocumentTitles>({});

/** Gives the chat inside it the documents its replies may link to. */
export function DocumentTitlesProvider({
  titles,
  children,
}: {
  titles: DocumentTitles;
  children: ReactNode;
}) {
  return (
    <DocumentTitlesContext value={titles}>{children}</DocumentTitlesContext>
  );
}
