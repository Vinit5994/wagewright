"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { ConnectButton } from "@/components/wallet/ConnectButton";
import { useWallet } from "@/components/wallet/WalletProvider";

/** Sends a connected wallet to its own activity page; asks to connect otherwise. */
export default function Me() {
  const w = useWallet();
  const router = useRouter();
  useEffect(() => {
    if (w.status === "connected" && w.account) router.replace(`/me/${w.account}`);
  }, [w.status, w.account, router]);

  return (
    <main className="page">
      <div className="panel" style={{ maxWidth: 520 }}>
        <span className="label">My activity</span>
        <p style={{ margin: 0, lineHeight: 1.55, color: "var(--body)" }}>
          Connect your Hedera wallet to see the tasks you posted, the bids you sealed and the
          payouts you received.
        </p>
        <div>
          <ConnectButton />
        </div>
      </div>
    </main>
  );
}
