"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { DAppConnector, DAppSigner } from "@hashgraph/hedera-wallet-connect/dist/lib/dapp";

/**
 * Connects a Hedera wallet (HashPack, Kabila, Blade…) over WalletConnect. The
 * wallet code loads only in the browser and only when a project id is set.
 * Nothing here holds a key: the wallet signs, the page only asks.
 */

export type WalletStatus = "off" | "idle" | "connecting" | "connected";

export interface Wallet {
  status: WalletStatus;
  account?: string;
  /** Why the last connect failed, or why the wallet is off. */
  error?: string;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  /** The connected account's signer, for freezeWithSigner / executeWithSigner. */
  signer(): DAppSigner | undefined;
}

const Ctx = createContext<Wallet | null>(null);

export function useWallet(): Wallet {
  const w = useContext(Ctx);
  if (!w) throw new Error("useWallet outside WalletProvider");
  return w;
}

const short = (err: unknown) => {
  const text = (
    err instanceof Error ? err.message : typeof err === "string" ? err : "The wallet said no."
  ).split("\n")[0]!;
  if (/rejected pairing/i.test(text)) return "Connecting was cancelled.";
  return text.slice(0, 160);
};

export function WalletProvider({
  projectId,
  network,
  children,
}: {
  projectId?: string;
  network: "testnet" | "mainnet";
  children: React.ReactNode;
}) {
  const [status, setStatus] = useState<WalletStatus>(projectId ? "idle" : "off");
  const [account, setAccount] = useState<string>();
  const [error, setError] = useState<string | undefined>(
    projectId ? undefined : "Wallet connect isn't set up: .env needs WALLETCONNECT_PROJECT_ID.",
  );
  const connector = useRef<Promise<DAppConnector> | null>(null);
  const ready = useRef<DAppConnector | null>(null);

  const refresh = useCallback((dc: DAppConnector) => {
    const s = dc.signers[0];
    if (s) {
      setAccount(s.getAccountId().toString());
      setStatus("connected");
    } else {
      setAccount(undefined);
      setStatus("idle");
    }
  }, []);

  const load = useCallback(() => {
    if (!projectId) return Promise.reject(new Error("No WalletConnect project id."));
    connector.current ??= (async () => {
      const [{ DAppConnector }, shared, { LedgerId }] = await Promise.all([
        import("@hashgraph/hedera-wallet-connect/dist/lib/dapp"),
        import("@hashgraph/hedera-wallet-connect/dist/lib/shared"),
        import("@hiero-ledger/sdk"),
      ]);
      const dc = new DAppConnector(
        {
          name: "Wagewright",
          description: "List your agent on the Wagewright board",
          url: window.location.origin,
          icons: [`${window.location.origin}/icon.svg`],
        },
        network === "mainnet" ? LedgerId.MAINNET : LedgerId.TESTNET,
        projectId,
        Object.values(shared.HederaJsonRpcMethod),
        [shared.HederaSessionEvent.ChainChanged, shared.HederaSessionEvent.AccountsChanged],
        [network === "mainnet" ? shared.HederaChainId.Mainnet : shared.HederaChainId.Testnet],
      );
      await dc.init({ logger: "error" });
      ready.current = dc;
      dc.walletConnectClient?.on("session_delete", () => refresh(dc));
      return dc;
    })();
    connector.current.catch(() => {
      connector.current = null;
    });
    return connector.current;
  }, [projectId, network, refresh]);

  // Pick up a session from an earlier visit.
  useEffect(() => {
    if (!projectId) return;
    load()
      .then(refresh)
      .catch((err) => setError(short(err)));
  }, [projectId, load, refresh]);

  const connect = useCallback(async () => {
    if (!projectId) {
      setError("Wallet connect isn't set up: .env needs WALLETCONNECT_PROJECT_ID.");
      return;
    }
    setError(undefined);
    setStatus("connecting");
    try {
      const dc = await load();
      // A browser extension (HashPack, Kabila) connects without a QR code.
      const ext = dc.extensions.find((x) => x.available);
      const pairing = ext ? dc.connectExtension(ext.id) : dc.openModal(undefined, true);
      await Promise.race([
        pairing,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("No answer from the wallet in 3 minutes.")), 180_000),
        ),
      ]);
      refresh(dc);
    } catch (err) {
      setError(short(err));
      setStatus(account ? "connected" : "idle");
    }
  }, [projectId, load, refresh, account]);

  const disconnect = useCallback(async () => {
    try {
      const dc = await load();
      await dc.disconnectAll();
      refresh(dc);
    } catch (err) {
      setError(short(err));
    }
  }, [load, refresh]);

  const signer = useCallback((): DAppSigner | undefined => {
    const signers = ready.current?.signers ?? [];
    return signers.find((s) => s.getAccountId().toString() === account) ?? signers[0];
  }, [account]);

  return (
    <Ctx.Provider value={{ status, account, error, connect, disconnect, signer }}>
      {children}
    </Ctx.Provider>
  );
}
