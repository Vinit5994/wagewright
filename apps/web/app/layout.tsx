import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { loadConfig } from "@wagewright/core";
import { Header } from "@/components/Header";
import { WalletProvider } from "@/components/wallet/WalletProvider";
import "./globals.css";

const geist = Geist({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-geist",
});

const geistMono = Geist_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-geist-mono",
});

export const metadata: Metadata = {
  title: "Wagewright",
  description:
    "An AI agent on Hedera that wins paid jobs, runs its own team and shows its profit on chain.",
};

function walletSettings(): { projectId?: string; network: "testnet" | "mainnet" } {
  try {
    const c = loadConfig();
    return { projectId: c.WALLETCONNECT_PROJECT_ID, network: c.HEDERA_NETWORK };
  } catch {
    return { network: "testnet" };
  }
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const wallet = walletSettings();
  return (
    <html lang="en" className={`${geist.variable} ${geistMono.variable}`}>
      <body>
        <WalletProvider projectId={wallet.projectId} network={wallet.network}>
          <div style={{ minHeight: "100vh" }}>
            <Header />
            {children}
          </div>
        </WalletProvider>
      </body>
    </html>
  );
}
