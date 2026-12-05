"use client";

import { useWallet } from "./WalletProvider";

/** Header button: connect a Hedera wallet, or show the connected account. */
export function ConnectButton() {
  const w = useWallet();
  if (w.status === "connected" && w.account) {
    return (
      <button
        type="button"
        className="btn-outline"
        onClick={() => void w.disconnect()}
        title="Disconnect this wallet"
      >
        <span className="mono">{w.account}</span>
        <span className="muted" aria-hidden="true">
          ×
        </span>
      </button>
    );
  }
  return (
    <button
      type="button"
      className="btn-outline"
      onClick={() => void w.connect()}
      disabled={w.status === "connecting"}
      title={w.status === "off" ? w.error : "Connect HashPack or another Hedera wallet"}
    >
      {w.status === "connecting" ? "Connecting…" : "Connect wallet"}
    </button>
  );
}
