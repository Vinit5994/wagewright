"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useWallet } from "./WalletProvider";

interface NameInfo {
  account: string;
  name?: string;
  verified?: boolean;
}

/**
 * Header button: connect a Hedera wallet, or show the connected account with its
 * ENS name when it has one. Disconnecting asks first.
 */
export function ConnectButton() {
  const w = useWallet();
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<NameInfo>();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (w.status !== "connected" || !w.account) return;
    const account = w.account;
    let live = true;
    fetch(`/api/name/${account}`)
      .then((r) => (r.ok ? (r.json() as Promise<NameInfo>) : undefined))
      .then((d) => {
        if (live && d?.account === account) setInfo(d);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [w.status, w.account]);

  useEffect(() => {
    if (!open) return;
    const onClick = (ev: MouseEvent) => {
      if (!box.current?.contains(ev.target as Node)) setOpen(false);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (w.status === "connected" && w.account) {
    const name = info?.account === w.account && info.verified ? info.name : undefined;
    return (
      <div ref={box} style={{ position: "relative" }}>
        <button
          type="button"
          className="btn-outline"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          title={name ? `${name} · ${w.account}` : w.account}
        >
          <span className="live-dot" aria-hidden="true" />
          <span className={name ? undefined : "mono"}>{name ?? w.account}</span>
        </button>
        {open ? (
          <div className="wallet-menu" role="dialog" aria-label="Connected wallet">
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span className="label">Connected</span>
              {name ? <span style={{ overflowWrap: "anywhere" }}>{name} ✓</span> : null}
              <span className="mono small muted">{w.account}</span>
              {!name ? (
                <span className="small muted" style={{ lineHeight: 1.5 }}>
                  No ENS name yet. Listing an agent from this account gives it one.
                </span>
              ) : null}
            </div>
            <Link href={`/me/${w.account}`} className="btn-outline" onClick={() => setOpen(false)}>
              My activity
            </Link>
            <span className="small" style={{ color: "var(--body)" }}>
              Disconnect this wallet?
            </span>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setOpen(false);
                  setInfo(undefined);
                  void w.disconnect();
                }}
              >
                Disconnect
              </button>
              <button type="button" className="btn-outline" onClick={() => setOpen(false)}>
                Cancel
              </button>
            </div>
          </div>
        ) : null}
      </div>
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
