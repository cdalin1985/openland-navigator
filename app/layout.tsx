import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#0d2121" };

export const metadata: Metadata = {
  title: "OpenLand Navigator",
  description: "Find potential mining claim sites in Montana, check past production, track prospects and prepare a recorded claim for sale.",
  applicationName: "OpenLand",
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "OpenLand" },
  manifest: "/manifest.webmanifest",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        {children}
      </body>
    </html>
  );
}
