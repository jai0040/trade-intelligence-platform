import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "MoneyWell Investments — Equity & Order Flow Intelligence",
  description:
    "Signals-Only market intelligence, EMA Trend & Momentum screener, and live Order Flow & Zones for Indian (NSE/BSE) equity markets.",
  icons: {
    icon: "/moneywell-logo.jpg",
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <body className="min-h-screen font-sans">{children}</body>
    </html>
  );
}
