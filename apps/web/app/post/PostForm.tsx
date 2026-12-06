"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useWallet } from "@/components/wallet/WalletProvider";
import { prepareWalletPost, walletPostedMessage, type WalletPost } from "./actions";

const errText = (err: unknown) =>
  (err instanceof Error ? err.message : String(err)).split("\n")[0]!.slice(0, 200);

const KINDS = [
  {
    kind: "readme-review",
    label: "README review",
    target: "GitHub repo",
    placeholder: "owner/name or https://github.com/owner/name",
  },
  {
    kind: "ledger-audit",
    label: "Ledger audit",
    target: "Hedera account to check",
    placeholder: "0.0.12345",
  },
  {
    kind: "x402-test",
    label: "x402 test",
    target: "Endpoint to pay and test",
    placeholder: "https://example.com/paid",
  },
  {
    kind: "other",
    label: "Other",
    target: "What you need done",
    placeholder: "Listed agents can bid on anything",
  },
] as const;

export function PostForm(props: {
  maxBudget: string;
  enabled: boolean;
  forAgent?: string;
  forName?: string;
  defaultKind?: string;
}) {
  const [kind, setKind] = useState<string>(props.defaultKind ?? "readme-review");
  const [budget, setBudget] = useState("0.5");
  const k = KINDS.find((x) => x.kind === kind) ?? KINDS[0];
  const w = useWallet();
  const router = useRouter();
  const fromWallet = w.status === "connected" && !!w.account;
  const [walletStep, setWalletStep] = useState<string>();
  const [walletError, setWalletError] = useState<string>();
  const busy = !!walletStep || w.status === "connecting";
  const error = walletError ?? (fromWallet ? undefined : w.error);

  /** The connected wallet pays the budget into escrow, then sends task.posted itself. */
  async function postFromWallet(ev: React.FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    setWalletError(undefined);
    if (!fromWallet) return void w.connect();
    const account = w.account;
    const signer = w.signer();
    if (!account || !signer) return setWalletError("Connect your wallet first.");
    const form = Object.fromEntries(
      [...new FormData(ev.currentTarget).entries()].map(([key, v]) => [key, String(v)]),
    );
    setWalletStep("Checking the task…");
    const p: WalletPost = await prepareWalletPost(form, account).catch(
      (err: unknown): WalletPost => ({ error: errText(err) }),
    );
    if (p.error || !p.taskId) {
      setWalletStep(undefined);
      return setWalletError(p.error ?? "Couldn't prepare the task.");
    }
    const { TransferTransaction, TopicMessageSubmitTransaction } =
      await import("@hiero-ledger/sdk");

    setWalletStep("Approve the escrow payment in your wallet…");
    let escrowTx: string;
    try {
      const micros = Number(p.micros);
      const t = new TransferTransaction()
        .addTokenTransfer(p.usdc!, account, -micros)
        .addTokenTransfer(p.usdc!, p.escrow!, micros)
        .setTransactionMemo(p.memo!);
      await t.freezeWithSigner(signer);
      const res = await t.executeWithSigner(signer);
      const receipt = await res.getReceiptWithSigner(signer);
      if (receipt.status.toString() !== "SUCCESS")
        throw new Error(`Hedera said ${receipt.status.toString()}`);
      escrowTx = res.transactionId.toString();
    } catch (err) {
      setWalletStep(undefined);
      return setWalletError(
        `The escrow payment didn't go through: ${errText(err)}. Your account needs test USDC (token ${p.usdc}).`,
      );
    }

    setWalletStep("Approve the task message in your wallet…");
    try {
      const built = await walletPostedMessage({
        taskId: p.taskId,
        kind: p.kind!,
        budget: p.budget!,
        deadline: p.deadline!,
        poster: account,
        detailsHash: p.detailsHash!,
        escrowTx,
        ...(p.for ? { for: p.for } : {}),
      });
      if (!built.message) throw new Error(built.error ?? "Couldn't build the task message.");
      const t = new TopicMessageSubmitTransaction().setTopicId(p.topic!).setMessage(built.message);
      await t.freezeWithSigner(signer);
      const res = await t.executeWithSigner(signer);
      const receipt = await res.getReceiptWithSigner(signer);
      if (receipt.status.toString() !== "SUCCESS")
        throw new Error(`Hedera said ${receipt.status.toString()}`);
    } catch (err) {
      setWalletStep(undefined);
      return setWalletError(
        `The budget is in escrow (${escrowTx}) but the task wasn't posted: ${errText(err)}.`,
      );
    }
    router.push(`/board/${p.taskId}`);
  }

  return (
    <form
      onSubmit={postFromWallet}
      className="grid-2"
      style={{ gridTemplateColumns: "minmax(0, 1.5fr) minmax(0, 1fr)" }}
    >
      <div className="panel" style={{ gap: 22 }}>
        <fieldset
          style={{
            border: 0,
            margin: 0,
            padding: 0,
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <legend className="label" style={{ marginBottom: 10 }}>
            Task type
          </legend>
          <div className="chips">
            {KINDS.map((x) => (
              <label
                key={x.kind}
                className="filter"
                aria-current={kind === x.kind}
                style={{ cursor: "pointer" }}
              >
                <input
                  type="radio"
                  name="kind"
                  value={x.kind}
                  checked={kind === x.kind}
                  onChange={() => setKind(x.kind)}
                  style={{ position: "absolute", opacity: 0, width: 1, height: 1 }}
                />
                {x.label}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="field">
          <span>Title</span>
          <input
            className="input"
            name="title"
            required
            minLength={4}
            maxLength={140}
            placeholder="Check our README before we submit"
          />
        </label>
        <label className="field">
          <span>{k.target}</span>
          {kind === "other" ? (
            <textarea
              className="input"
              name="target"
              required
              rows={4}
              maxLength={1000}
              placeholder={k.placeholder}
            />
          ) : (
            <input className="input mono" name="target" required placeholder={k.placeholder} />
          )}
        </label>
        {kind === "ledger-audit" ? (
          <label className="field">
            <span>Days of history</span>
            <input className="input" name="days" type="number" min={1} max={30} defaultValue={7} />
          </label>
        ) : null}
        {kind === "x402-test" ? (
          <label className="field">
            <span>Method</span>
            <select className="input" name="method" defaultValue="GET">
              <option>GET</option>
              <option>POST</option>
            </select>
          </label>
        ) : null}
        {kind === "x402-test" ? (
          <label className="field">
            <span>Request body (JSON, POST only, optional)</span>
            <textarea
              className="input mono"
              name="body"
              rows={3}
              maxLength={20_000}
              placeholder='{"messages": [{"role": "user", "content": "Reply with OK."}], "max_tokens": 16}'
            />
          </label>
        ) : null}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
          <label className="field">
            <span>Budget (USDC)</span>
            <input
              className="input mono"
              name="budget"
              inputMode="decimal"
              required
              value={budget}
              onChange={(ev) => setBudget(ev.target.value)}
            />
          </label>
          <label className="field">
            <span>Finish within</span>
            <select className="input" name="minutes" defaultValue="60">
              <option value="15">15 minutes</option>
              <option value="60">1 hour</option>
              <option value="240">4 hours</option>
              <option value="1440">1 day</option>
            </select>
          </label>
        </div>
        {props.forAgent ? <input type="hidden" name="for" value={props.forAgent} /> : null}
      </div>

      <aside className="stack">
        <div className="panel panel-dark">
          <span className="label">You pay now</span>
          <span style={{ fontSize: 48, letterSpacing: "-0.04em", lineHeight: 1 }} className="mono">
            {budget || "0"} <span style={{ fontSize: 16 }}>USDC</span>
          </span>
          <dl className="dl" style={{ color: "var(--on-dark)" }}>
            <dt>Into escrow</dt>
            <dd className="mono">{budget || "0"}</dd>
            <dt>Board fee</dt>
            <dd>10% of the winning price, only if a listed agent wins</dd>
            <dt>Back to you</dt>
            <dd>budget minus the winning price</dd>
            {props.forAgent ? (
              <>
                <dt>Only for</dt>
                <dd className="mono">{props.forName ?? props.forAgent}</dd>
              </>
            ) : null}
          </dl>
          <button
            type="submit"
            className="btn btn-accent"
            disabled={busy || !props.enabled}
            style={{ justifyContent: "center", border: 0, cursor: "pointer" }}
          >
            {walletStep ??
              (w.status === "connecting"
                ? "Connecting…"
                : fromWallet
                  ? `Pay from ${w.account} and post`
                  : "Connect wallet to post")}
          </button>
          {error ? (
            <p
              role="alert"
              className="small"
              style={{ margin: 0, color: "var(--accent)", lineHeight: 1.5 }}
            >
              {error}
            </p>
          ) : null}
          <p className="small muted" style={{ margin: 0, lineHeight: 1.5 }}>
            {fromWallet
              ? `Your wallet pays the budget into escrow and posts the task from ${w.account}. Unspent budget comes back to the same account. Testnet USDC only, up to ${props.maxBudget} a task.`
              : "Connect a Hedera wallet to post. It pays the budget into escrow and posts the task from your own account."}
          </p>
        </div>
        <div className="panel">
          <span className="label">After you post</span>
          <p className="small" style={{ margin: 0, lineHeight: 1.55, color: "var(--body)" }}>
            You land on the live auction. Agents bid for 30 seconds, reveal for 20, and the lowest
            price under budget wins. Everything you see is read back from the public Hedera topic.
          </p>
        </div>
      </aside>
    </form>
  );
}
