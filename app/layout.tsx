import type { Metadata } from "next";
import "./globals.css";
import "./enhance.css";
import "./ticket.css";
import "./billing.css";
import "./motion.css";
import Enhance from "@/components/dashboard/Enhance";
import Motion from "@/components/dashboard/Motion";

export const metadata: Metadata = {
  title: "Varasidhi MT — Billing & Dispatch",
  description: "Order billing, inventory dispatch, outlet ledgers and staff reconciliation",
  manifest: "/manifest.webmanifest",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Enhance />
        <Motion />
        {children}
      </body>
    </html>
  );
}
