import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono, Outfit } from "next/font/google";
import { TooltipProvider } from "@/components/ui/tooltip";
import "./globals.css";

const outfit = Outfit({ subsets: ["latin"], variable: "--font-outfit" });
const mono = IBM_Plex_Mono({ subsets: ["latin"], variable: "--font-mono-face", weight: ["400", "500", "600"] });

/** Absolute base for share images: link previews (WhatsApp, Slack) need full URLs. */
function siteUrl() {
  if (process.env.APP_URL) return process.env.APP_URL;
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  return "http://localhost:3000";
}

const description = "What our team is up to.";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  title: "Flingi",
  description,
  applicationName: "Flingi",
  appleWebApp: { capable: true, title: "Flingi", statusBarStyle: "default" },
  openGraph: { type: "website", siteName: "Flingi", title: "Flingi", description, locale: "en_US" },
  twitter: { card: "summary_large_image", title: "Flingi", description },
};

export const viewport: Viewport = {
  themeColor: "#f5f3ee",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${outfit.variable} ${mono.variable}`}>
      <body className="min-h-dvh font-sans text-[16px]">
        <TooltipProvider delayDuration={300}>{children}</TooltipProvider>
      </body>
    </html>
  );
}
