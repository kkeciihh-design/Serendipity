import type { Metadata, Viewport } from "next";
import { Noto_Serif_SC } from "next/font/google";
import "./globals.css";
import { headers } from "next/headers";
import { readInstanceState } from "@/scripts/restore-core.mjs";
import { getDatabasePath } from "@/lib/data-directory";
import { DataGenerationBanner } from "./components/data-generation-banner";

const serif = Noto_Serif_SC({ weight: ["600"], subsets: ["latin"], display: "swap", variable: "--font-noto-serif-sc", preload: false });

export const metadata: Metadata = {
  title: { default: "Serendipity", template: "%s · Serendipity" },
  description: "AI 旅行规划助手：把想法整理成可确认、可执行的旅行计划。",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#F7F6F1",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const requestHeaders = await headers();
  const generation = requestHeaders.get("x-page-data-generation") ?? readInstanceState(getDatabasePath()).dataGeneration;
  return (
    <html lang="zh-CN" className={serif.variable}>
      <head><meta name="serendipity-data-generation" content={generation} /></head>
      <body className="bg-canvas text-ink antialiased"><DataGenerationBanner />{children}</body>
    </html>
  );
}
