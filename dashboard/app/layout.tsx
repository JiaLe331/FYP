import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Paddy Sentinel — UM Rooftop Disease Monitor",
  description: "Real-time paddy disease detection dashboard powered by YOLOv8 and DJI Mini 2 drone — Urban Rooftop Paddy Farm, Universiti Malaya",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Rajdhani:wght@400;500;600;700&family=Share+Tech+Mono&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="min-h-full">{children}</body>
    </html>
  );
}
