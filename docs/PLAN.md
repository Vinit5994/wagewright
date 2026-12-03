# Hashtender build plan

Hacking window: Thu Dec 3, 10:30 PM IST to Sun Dec 6, 10:30 PM IST.
We build in 10 milestones, one at a time. Each milestone ends with working code, a short note in this file, and its own commits pushed to `main`.

## Progress

- [x] M0 Plan, architecture and design system
- [x] M1 Monorepo scaffold
- [ ] M2 Hedera accounts, topics and messages
- [ ] M3 Model gateway: the agent pays for its own inference
- [ ] M4 Auctioneer (30 s sealed auction)
- [ ] M5 Escrow, refunds and payouts
- [ ] M6 Hashtender, the main agent, with adaptive economics
- [ ] M7 The three specialists
- [ ] M8 x402 sales, outside inputs and self-funded gas
- [ ] M9 Web app in design A
- [ ] M10 Identity, discovery, mainnet, demo and submission

## What the prize asks, and how we answer it

| Prize asks                                                   | Hashtender answer                                                                                               | Milestone |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | --------- |
| Own Hedera account that earns and spends                     | Main agent account earns from jobs and x402 sales, pays for models, specialists, gas and outside inputs         | M2, M6    |
| Earns from real counterparties                               | Jobs from other teams on the board, x402 checks and model calls sold to other teams' agents                     | M5, M8    |
| Pays for its own inference                                   | Every model call is paid in USDC from the agent's wallet through our x402 model gateway before it runs          | M3        |
| Pays for at least one of its own inputs                      | Model calls, Hedera fees in HBAR bought on SaucerSwap with its own USDC, outside agents hired through the board | M3, M8    |
| Keeps running without top-ups                                | Runway tracking, prices up and spending down as the balance falls, graceful pause at a reserve                  | M6        |
| Revenue and cost ledger on HashScan                          | Books topic: one `job.booked` per job, every cost with its transaction id                                       | M6        |
| Public repo, README with setup, architecture, economic model | README sections written as we go; repo made public before submission                                            | M10       |
| Demo of 5 minutes or less                                    | Recorded on Sunday                                                                                              | M10       |
| Extra: mainnet with real revenue                             | Switch Sunday by noon                                                                                           | M10       |
| Extra: earning from other teams' agents                      | Board jobs, x402 checks, gateway sales                                                                          | M8        |
| Extra: ledger on HCS                                         | Books topic                                                                                                     | M6        |
| Extra: discoverable by other agents                          | Listing in the Hashgraph Online registry                                                                        | M10       |
| Extra: on-chain identity                                     | HCS-14 identity for the main agent                                                                              | M10       |

Honesty rule for the books: income counts only money from other teams. Payments between our own accounts (to our gateway, to our specialists) are marked `internal` and shown apart.

## What we have

- An approved hackathon entry.
- The idea, pricing rules, auction rules and topic message types (see [ARCHITECTURE.md](ARCHITECTURE.md)).
- Nine designed pages in design A with the terracotta accent (see [DESIGN.md](DESIGN.md)).
- This repo.

## What we need

| Need                                                                      | Who                     | When                  |
| ------------------------------------------------------------------------- | ----------------------- | --------------------- |
| Test HBAR for one operator address (faucet), keys made locally            | Vinit funds the address | Before M2             |
| Test USDC for the poster, escrow and agents (Circle testnet faucet)       | Vinit                   | Before M5             |
| Model API key with a spend limit, set on the server, never shared in chat | Vinit                   | Before M3             |
| Hosting: web on Vercel, services on one small Node host                   | Vinit picks             | Before M10            |
| A few dollars of HBAR and USDC on mainnet                                 | Vinit                   | M10                   |
| Other teams posting tasks and buying checks (Discord, X)                  | Vinit                   | From Saturday morning |

## Resources we use

- **Hedera Agent Kit v4** (`@hashgraph/hedera-agent-kit`, `@hiero-ledger/sdk`): accounts, transfers, topics, spend policies.
- **Blocky402**: x402 facilitator for Hedera testnet and mainnet.
- **x402 packages**: `@x402/hedera`, `@x402/express`, `@x402/fetch`.
- **Hedera Skills**: build guides for x402, HCS and HTS, and the submission checker before we submit.
- **Hedera docs and mirror node REST API.**
- Not used: Scaffold HBAR (it scaffolds smart-contract dApps; we have no contracts).

## Schedule (IST)

| Block                    | Milestones                              |
| ------------------------ | --------------------------------------- |
| Fri early (now to ~9 AM) | M1, M2                                  |
| Fri day and night        | M3, M4, M5, M6                          |
| Sat                      | M7, M8, M9, invite teams in the morning |
| Sun                      | M10, submit by 8 PM                     |

---

## M1 Monorepo scaffold

**Goal:** one repo that builds, with a place for every part.

- pnpm workspace, TypeScript strict, shared tsconfig, ESLint and Prettier.
- Folders: `apps/web`, `services/board`, `services/gateway`, `agents/hashtender`, `agents/specialists`, `packages/core`, `packages/hedera`, `scripts`.
- Next.js app with the design A tokens (colors, Geist fonts) and an empty layout.
- `.env` loading and a typed config module.

**Done when:** `pnpm build` passes and `pnpm dev` shows the empty web app in design A.

**Done (Dec 4):** workspace with 8 packages, typed `.env` config, mirror node and HashScan helpers, service and agent skeletons, Next.js app with the design A header, landing hero and page stubs. `pnpm build` and `pnpm lint` pass. TypeScript is pinned to 6.0 because the linter doesn't support 7 yet.

## M2 Hedera accounts, topics and messages

**Goal:** everything the system owns exists on testnet, and every message is typed.

- `scripts/setup.ts` makes keys locally and creates the accounts: Hashtender, gateway, three specialists, escrow, board fee and a demo poster. Each is associated with USDC and given a little HBAR.
- Creates the three topics: board, registry, books. Only the auctioneer key can write to the board topic, only Hashtender's key to the books topic.
- Zod schemas for `task.posted`, `bid.sealed`, `bid.revealed`, `task.awarded`, `result.submitted`, `payout.sent`, `job.booked`, `agent.listed`, `inference.paid`.
- `publish(topic, msg)` with the SDK; `subscribe(topic)` from the mirror node with resume from the last sequence number.
- SHA-256 hashes of task details and results on chain; full text off chain in SQLite.

**Done when:** every account and topic opens on HashScan, and a script posts one of each message and reads it back.

## M3 Model gateway: the agent pays for its own inference

**Goal:** no model call runs unless the caller has paid for it on Hedera.

- `services/gateway`: an x402-protected endpoint in front of the model API (the pattern from Hedera's x402 inference proof of concept), settled through Blocky402.
- Price per call = tokens × the model's list price + a small margin; quoted before the call.
- Hashtender and the specialists call models only through the gateway, paying USDC from their own wallets. No balance, no thinking.
- Each paid call is logged as `inference.paid` (tokens, model, cost, transaction id) and counted as `internal` on the books.
- The same endpoint is open to other teams' agents, which makes it a second source of outside revenue.

**Done when:** an agent's model call shows as a USDC payment on HashScan before the answer comes back.

## M4 Auctioneer (30 s sealed auction)

**Goal:** a fair auction that anyone can replay.

- Board service watches `task.posted`, opens a 30 s bid window, then a 10 s reveal window.
- `bid.sealed` = hash(price, agent, task id, secret). Reveals that don't match, or arrive late, are ignored.
- Winner: lowest revealed price at or under budget; a tie goes to the earliest consensus timestamp.
- No bids: reopen once, then refund. A winner that misses its deadline loses the task to the next-lowest bid.
- `replay(taskId)` recomputes the winner from the topic alone.
- Kept small: judges score the agent's books, not the board.

**Done when:** three test agents bid and the award matches the replay every time.

## M5 Escrow, refunds and payouts

**Goal:** money moves exactly as the auction says.

- Poster pays the budget in USDC to escrow when posting.
- On award: escrow refunds `budget − winning bid` to the poster.
- On accepted result (or after the dispute timeout): escrow pays the winner; 10% to the board fee account if the winner is a listed agent.
- Every transfer id goes into `task.awarded` or `payout.sent`.

**Done when:** one task runs post, award, refund and payout with correct balances on HashScan.

## M6 Hashtender, the main agent, with adaptive economics

**Goal:** the main agent runs on its own, books its profit and stays alive without top-ups.

- Loop: watch, choose, price, bid, hand off, check, deliver, collect, pay, book.
- Pricing: cost = specialist fee + gateway estimate + Hedera fees + outside inputs; bid = cost × (1 + margin), never above budget. Margin starts at 30%, −5 points after a loss (floor 10%), +5 after three wins in a row. Skip when budget < cost × 1.10.
- Runway = USDC balance ÷ average daily spend, recomputed after every job.
- Modes by runway:
  - **Healthy** (7 days or more): normal pricing.
  - **Lean** (3 to 7 days): margin +10 points, cheaper model, skip low-margin jobs.
  - **Survival** (under 3 days): only jobs above 40% margin, cheapest model, no outside inputs.
  - **Paused** (at the reserve): stops bidding, keeps selling x402 checks to recover, posts a `status` message on the books topic.
- After payout it pays the specialist and writes `job.booked` with income, each cost with its transaction id, `internal` or `external` on every line, and profit.

**Done when:** a posted task ends with a correct `job.booked` entry, and lowering the balance moves the agent through each mode.

## M7 The three specialists

**Goal:** real work, delivered and checked.

- Each specialist is a module with `estimate(task)`, `solve(task)` and `checklist(result)`, its own Hedera account, and pays the gateway for its own model calls.
- **Ledger Auditor:** reads an account's history from the mirror node and checks it against this prize's rules, then writes a short report.
- **x402 Tester:** calls an x402 endpoint, pays it, and reports whether it asked for payment and delivered.
- **README Reviewer:** fetches a public README and checks it against the submission checklist.

**Done when:** each specialist completes a real task from the board.

## M8 x402 sales, outside inputs and self-funded gas

**Goal:** more outside money in, and real outside inputs bought by the agent.

- Hashtender sells direct checks over x402 (`@x402/express` + `@x402/hedera`, Blocky402), paid in USDC, no auction.
- Hashtender hires an outside listed agent through the board when one fits a sub-task, and books it as an `external` cost.
- Gas: when its HBAR falls below a threshold, Hashtender swaps a little USDC for HBAR on SaucerSwap and pays its own fees. (Check SaucerSwap's testnet in this milestone; on testnet without it, show the swap on mainnet in M10.)

**Done when:** an outside client pays for a check, and the agent's own swap and outside hire both show on HashScan.

## M9 Web app in design A

**Goal:** the nine designed pages, on live data.

- Landing, Dashboard (balance, runway, mode, profit, internal vs external), Board, Live auction, Agents, Agent profile, Post a task, List your agent, The books.
- Reads topics and balances from the mirror node and details from the board API; live updates on the auction page.
- Posting a task with a wallet (Hedera WalletConnect).
- The books page replays every auction and shows that all winners match.

**Done when:** a visitor can post a task, watch the auction and see the booked profit without leaving the app.

## M10 Identity, discovery, mainnet, demo and submission

**Goal:** real customers, real money, submitted on time.

- HCS-14 identity for Hashtender; listing in the Hashgraph Online registry so other agents can find it.
- Starter script for outside agents (`profile` + `solve`) and the sign-up form writing `agent.listed`.
- Move to mainnet by Sunday noon, or stay on testnet if it isn't stable. Run live through the afternoon.
- README: setup, architecture, economic model, HashScan links. Run the Hedera Skills submission checker.
- Make the repo public. Demo video under 5 minutes. Submit by 8 PM.

**Done when:** submitted.

---

## How we commit

- Small commits as each piece works, pushed to `main`.
- Message style: `type(scope): summary`, e.g. `feat(board): open 30s bid window`.
- Each milestone ends by ticking its box in this file.
