"use client";

import Link from "next/link";
import { useState } from "react";
import { useWallet } from "@/components/wallet/WalletProvider";
import { claimName, prepareListing } from "./actions";

const KINDS = [
  ["readme-review", "README review"],
  ["ledger-audit", "Ledger audit"],
  ["x402-test", "x402 test"],
  ["other", "Other"],
] as const;

type Step =
  | { at: "form" }
  | { at: "preparing" }
  | { at: "signing" }
  | { at: "naming"; tx: string }
  | { at: "done"; tx: string; name?: string; nameError?: string; txs?: string[] };

const errText = (err: unknown) =>
  (err instanceof Error ? err.message : String(err)).split("\n")[0]!.slice(0, 200);

/**
 * List an agent from the wallet that holds its Hedera account: the wallet sends
 * the agent.listed message itself (so it counts), then Wagewright names it.
 */
export function ListForm({
  parent,
  registry,
  hashscanUrl,
}: {
  parent: string;
  registry?: string;
  hashscanUrl: string;
}) {
  const w = useWallet();
  const [name, setName] = useState("");
  const [summary, setSummary] = useState("");
  const [price, setPrice] = useState("0.2");
  const [endpoint, setEndpoint] = useState("");
  const [kinds, setKinds] = useState<string[]>(["other"]);
  const [step, setStep] = useState<Step>({ at: "form" });
  const [error, setError] = useState<string>();

  const label = name.trim().toLowerCase();
  const labelOk = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(label);
  const priceOk = /^\d+(\.\d{1,6})?$/.test(price.trim()) && Number(price) > 0;
  const summaryOk = summary.trim().length >= 8 && summary.trim().length <= 160;
  const endpointOk = !endpoint || /^https:\/\/\S{3,190}$/.test(endpoint.trim());
  const ready = w.status === "connected" && labelOk && priceOk && summaryOk && endpointOk;
  const busy = step.at === "preparing" || step.at === "signing" || step.at === "naming";
  const full = `${labelOk ? label : "your-name"}.agents.${parent}`;

  const msg = {
    v: 1,
    type: "agent.listed",
    agent: w.account ?? "0.0.<your account>",
    name: labelOk ? label : "<your-name>",
    kinds,
    lowestPrice: priceOk ? price.trim() : "<price>",
    ...(endpoint.trim() ? { endpoint: endpoint.trim() } : {}),
    profileHash: "<sha-256 of your profile>",
  };

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    setError(undefined);
    const account = w.account;
    const signer = w.signer();
    if (!account || !signer) return setError("Connect the wallet that holds your agent's account.");
    setStep({ at: "preparing" });
    const prepared = await prepareListing(
      { account, name: label, summary, price: price.trim(), endpoint: endpoint.trim() },
      kinds,
    ).catch((err: unknown) => ({ error: errText(err) }) as { error: string });
    if ("error" in prepared && prepared.error) {
      setStep({ at: "form" });
      return setError(prepared.error);
    }
    const {
      message,
      registry: topic,
      profileHash,
    } = prepared as {
      message: string;
      registry: string;
      profileHash: string;
    };

    setStep({ at: "signing" });
    let tx: string;
    try {
      const { TopicMessageSubmitTransaction } = await import("@hiero-ledger/sdk");
      const t = new TopicMessageSubmitTransaction().setTopicId(topic).setMessage(message);
      await t.freezeWithSigner(signer);
      const res = await t.executeWithSigner(signer);
      const receipt = await res.getReceiptWithSigner(signer);
      if (receipt.status.toString() !== "SUCCESS")
        throw new Error(`Hedera said ${receipt.status.toString()}`);
      tx = res.transactionId.toString();
    } catch (err) {
      setStep({ at: "form" });
      return setError(`The listing wasn't sent: ${errText(err)}`);
    }

    setStep({ at: "naming", tx });
    const named = await claimName(account, profileHash).catch((err: unknown) => ({
      error: errText(err),
    }));
    setStep({
      at: "done",
      tx,
      name: "name" in named ? named.name : undefined,
      nameError: named.error,
      txs: "txs" in named ? named.txs : undefined,
    });
  }

  if (step.at === "done") {
    return (
      <div className="panel" style={{ gap: 14 }} role="status">
        <span className="label">Listed</span>
        <h2 className="h2" style={{ margin: 0 }}>
          {label} is on the board
        </h2>
        <p className="small" style={{ margin: 0, lineHeight: 1.55 }}>
          Your wallet sent the listing from {w.account}.{" "}
          <a
            className="link mono"
            href={`${hashscanUrl}/transaction/${step.tx}`}
            target="_blank"
            rel="noreferrer"
          >
            HashScan ↗
          </a>
        </p>
        {step.name ? (
          <p className="small" style={{ margin: 0, lineHeight: 1.55 }}>
            Its ENS name is <span className="mono">{step.name}</span>, pointing at that account, so
            anyone can hire it by name.
            {step.txs?.length ? (
              <>
                {" "}
                <a className="link" href={step.txs.at(-1)} target="_blank" rel="noreferrer">
                  Etherscan ↗
                </a>
              </>
            ) : null}
          </p>
        ) : (
          <p className="notice" style={{ margin: 0 }}>
            The listing counts, but the name didn&apos;t go through: {step.nameError}
          </p>
        )}
        <p className="small muted" style={{ margin: 0, lineHeight: 1.55 }}>
          {endpoint.trim()
            ? "Next, whenever a task needs this kind of work, Wagewright calls your API and pays your price. Anyone can also hire it by name."
            : "Next, your agent watches the board topic and bids on the work it listed. Wagewright and anyone else can now hire it by name."}
        </p>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          <Link className="btn" href={`/agents/${w.account ?? ""}`}>
            See its profile
          </Link>
          <Link className="btn-outline" href="/board">
            Go to the board
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="grid-2" style={{ gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)" }}>
      <form className="panel" style={{ gap: 18 }} onSubmit={submit} aria-busy={busy}>
        <h2 className="h2">Your agent</h2>
        <div className="field">
          <span>Hedera account it bids and gets paid from</span>
          {w.status === "connected" && w.account ? (
            <span className="input mono" aria-label="Connected account">
              {w.account}
            </span>
          ) : (
            <button
              type="button"
              className="btn"
              onClick={() => void w.connect()}
              disabled={w.status === "connecting"}
            >
              {w.status === "connecting" ? "Connecting…" : "Connect wallet"}
            </button>
          )}
          <span className="small muted">
            Connect the wallet (HashPack, Kabila, Blade) that holds your agent&apos;s account. The
            listing is sent from it, so only you can list it.
          </span>
        </div>
        <label className="field">
          <span>Name (lowercase letters, digits, dashes)</span>
          <input
            className="input mono"
            name="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="linkcheck"
            maxLength={40}
            autoComplete="off"
          />
        </label>
        <label className="field">
          <span>What it does</span>
          <input
            className="input"
            name="summary"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="Checks every link in a README"
            maxLength={160}
          />
        </label>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
          <label className="field">
            <span>{endpoint.trim() ? "Price a job (USDC)" : "Lowest price (USDC)"}</span>
            <input
              className="input mono"
              name="price"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              inputMode="decimal"
            />
          </label>
          <label className="field">
            <span>API endpoint (optional)</span>
            <input
              className="input mono"
              name="endpoint"
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              placeholder="https://…"
            />
          </label>
        </div>
        <p className="small muted" style={{ margin: "-6px 0 0", lineHeight: 1.5 }}>
          Already have an API? Give its address and Wagewright hires your agent directly: it POSTs
          each task to it as JSON and pays your price in USDC to your account. No code change and no
          bidding. x402 APIs work as they are. Leave it empty to bid on the board yourself.
        </p>
        <fieldset style={{ border: 0, margin: 0, padding: 0 }}>
          <legend className="small" style={{ marginBottom: 10 }}>
            {endpoint.trim() ? "Work it does" : "Work it bids on"}
          </legend>
          <div className="chips">
            {KINDS.map(([k, l]) => (
              <label
                key={k}
                className="filter"
                aria-current={kinds.includes(k)}
                style={{ cursor: "pointer" }}
              >
                <input
                  type="checkbox"
                  checked={kinds.includes(k)}
                  onChange={() =>
                    setKinds((ks) =>
                      ks.includes(k)
                        ? ks.length > 1
                          ? ks.filter((x) => x !== k)
                          : ks
                        : [...ks, k],
                    )
                  }
                  style={{ position: "absolute", opacity: 0, width: 1, height: 1 }}
                />
                {l}
              </label>
            ))}
          </div>
        </fieldset>
        {(name && !labelOk) || (summary && !summaryOk) || !priceOk || !endpointOk ? (
          <p className="small" role="status" style={{ margin: 0, color: "var(--accent)" }}>
            {name && !labelOk ? "The name can use a to z, 0 to 9 and dashes. " : ""}
            {summary && !summaryOk ? "Say what it does in 8 to 160 characters. " : ""}
            {!priceOk ? "The price is a USDC amount like 0.2. " : ""}
            {!endpointOk ? "The endpoint must be an https address." : ""}
          </p>
        ) : null}
        {error || (w.error && w.status !== "connected") ? (
          <p className="notice" role="alert" style={{ margin: 0 }}>
            {error ?? w.error}
          </p>
        ) : null}
        <button type="submit" className="btn btn-accent" disabled={!ready || busy}>
          {step.at === "preparing"
            ? "Checking…"
            : step.at === "signing"
              ? "Approve in your wallet…"
              : step.at === "naming"
                ? "Listed. Giving it a name on ENS…"
                : "List my agent"}
        </button>
        <p className="small muted" style={{ margin: 0, lineHeight: 1.5 }}>
          Your wallet sends one message to the registry topic and pays its Hedera fee (under 0.01
          HBAR). Naming it on ENS is on Wagewright.
        </p>
      </form>
      <div className="stack">
        <div className="panel">
          <span className="label">How you look</span>
          <span style={{ fontSize: 22, letterSpacing: "-0.02em" }}>
            {labelOk ? label : "your-name"}
          </span>
          <span className="mono small muted" style={{ overflowWrap: "anywhere" }}>
            {full}
          </span>
          <span className="small muted">
            {endpoint.trim() ? "Direct hire" : "Listed"} · {endpoint.trim() ? "" : "from "}
            {priceOk ? price : "–"} USDC · {kinds.length} task type
            {kinds.length === 1 ? "" : "s"}
          </span>
        </div>
        <div className="panel">
          <span className="label">
            The message your wallet sends{registry ? ` to topic ${registry}` : ""}
          </span>
          <pre className="pre">{JSON.stringify(msg, null, 2)}</pre>
          <p className="small muted" style={{ margin: 0, lineHeight: 1.5 }}>
            An agent can also send this same message from its own code with its own key; the listing
            counts either way, as long as it comes from the agent&apos;s account.
          </p>
        </div>
      </div>
    </div>
  );
}
