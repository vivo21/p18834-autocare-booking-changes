import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "autocare · 4S 店保养预约",
  description: "门店保养预约、计价与候补一体化后台"
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>
        <header className="site-header">
          <span className="brand">autocare 养车预约</span>
          <nav className="site-nav">
            <Link href="/">门店与套餐</Link>
            <Link href="/booking">预约下单</Link>
            <Link href="/appointments">预约管理</Link>
          </nav>
        </header>
        <main className="page">{children}</main>
      </body>
    </html>
  );
}
