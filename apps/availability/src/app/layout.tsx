import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Providers } from "@/components/Providers";
import BottomNav from "@/components/BottomNav";
import { auth } from "@/auth";

export const metadata: Metadata = {
  title: "FolkOPS",
  description: "Guide availability & job dispatch board",
  manifest: "/manifest.json",
  appleWebApp: { capable: true, title: "FolkOPS", statusBarStyle: "default" },
  icons: { icon: "/icon-192.png", apple: "/apple-touch-icon.png" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // "cover" makes iOS expose the safe-area insets (env(safe-area-inset-*)) so the
  // bottom nav / sheets clear the iPhone notch + home indicator in standalone PWA.
  viewportFit: "cover",
  themeColor: "#a7351e",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Sarabun:wght@400;500;600;700;800&family=Lora:wght@500;600;700&family=DM+Sans:wght@400;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <Providers>{children}</Providers>
        <BottomNav role={session?.user?.role} />
      </body>
    </html>
  );
}
