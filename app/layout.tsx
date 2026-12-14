import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pool Desk",
  description: "A live Uniswap v4 pool you can swap and add liquidity to.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
