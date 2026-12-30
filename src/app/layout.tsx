import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Suspense } from "react";
import { OutsideChat } from "@/components/outside-chat";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { customer } from "@/lib/customer";

import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const description =
  "An enterprise workflow platform that runs the repetitive work between people and systems, such as requests, approvals and handoffs.";

// Link previews fall back to each page's own <title> and description, so
// the Open Graph and Twitter tags here only set what's shared by every page.
export const metadata: Metadata = {
  title: {
    default: customer.assistant,
    template: `%s · ${customer.assistant}`,
  },
  description,
  applicationName: customer.assistant,
  openGraph: { type: "website", siteName: customer.assistant, locale: "en_US" },
  twitter: { card: "summary" },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <SiteHeader />
        {children}
        {/* A route with an unknown parameter, such as /requests/[id], has no
            segment to read while prerendering: it isn't the chat. */}
        <Suspense fallback={<SiteFooter />}>
          <OutsideChat>
            <SiteFooter />
          </OutsideChat>
        </Suspense>
      </body>
    </html>
  );
}
