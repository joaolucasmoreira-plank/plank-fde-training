import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { config } from "@/lib/config";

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

export const metadata: Metadata = {
  title: { default: config.name, template: `%s · ${config.name}` },
  description,
  applicationName: config.name,
  openGraph: {
    type: "website",
    siteName: config.name,
    title: config.name,
    description,
    locale: "en_US",
  },
  twitter: { card: "summary", title: config.name, description },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
