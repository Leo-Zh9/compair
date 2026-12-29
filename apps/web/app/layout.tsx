import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Compair",
  description: "Compare revisions of a STEP assembly",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
