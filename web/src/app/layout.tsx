import type { Metadata, Viewport } from "next";
import { Toaster } from "sonner";
import "./globals.css";
import { ThemeScript } from "@/components/theme-script";
import { TopNav } from "@/components/top-nav";
import { PersistentImageWorkspace } from "@/components/persistent-image-workspace";

export const metadata: Metadata = {
  title: "AI 创作平台",
  description: "AI 图像创作与多模型画廊工作台",
  icons: {
    icon: [{ url: "/fish-favicon.svg?v=1.16.20", type: "image/svg+xml" }],
    apple: [{ url: "/fish-favicon.svg?v=1.16.20", type: "image/svg+xml" }],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fafafa" },
    { media: "(prefers-color-scheme: dark)", color: "#171717" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <ThemeScript />
        <link rel="stylesheet" href="/fonts/ui-fonts-v1.css" />
      </head>
      <body className="font-sans antialiased">
        <Toaster position="top-center" richColors offset={48} />
        <main className="app-shell min-h-screen overflow-x-clip text-foreground transition-colors duration-200">
          <TopNav>
            <PersistentImageWorkspace />
            <div className="app-content mx-auto w-full max-w-[1680px] px-4 pb-8 pt-4 sm:px-6 lg:px-8">
              {children}
            </div>
          </TopNav>
        </main>
      </body>
    </html>
  );
}
