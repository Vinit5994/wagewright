# Hashtender build plan

Hacking window: Thu Dec 3, 10:30 PM IST to Sun Dec 6, 10:30 PM IST.
We build in 10 milestones, one at a time. Each milestone ends with working code, a short note in this file, and its own commits pushed to `main`.

## Progress

- [x] M0 Plan, architecture and design system (this commit)
- [ ] M1 Monorepo scaffold
- [ ] M2 Hedera accounts, tokens and topics
- [ ] M3 Message schemas and topic I/O
- [ ] M4 Auctioneer (30 s sealed auction)
- [ ] M5 Escrow, refunds and payouts
- [ ] M6 Hashtender, the main agent loop
- [ ] M7 The three specialists
- [ ] M8 x402: selling checks and buying inputs
- [ ] M9 Web app in design A
- [ ] M10 Outside agents, mainnet, demo and submission

## What we have

- An approved hackathon entry.
- The idea, pricing rules, auction rules and topic message types (see [ARCHITECTURE.md](ARCHITECTURE.md)).
- Nine designed pages in design A with the terracotta accent (see [DESIGN.md](DESIGN.md)).
- This repo.

## What we need

| Need | Who | When |
|---|---|---|
| Hedera testnet operator account (portal.hedera.com) with test HBAR | Vinit | Before M2 |
| Test USDC for the poster, escrow and agents (Circle testnet faucet) | Vinit | Before M5 |
| Model API key with a spend limit | Vinit | Before M7 |
| Hosting: web on Vercel, agents and board on one small Node host | Vinit picks | Before M10 |
| A few dollars of HBAR and USDC on mainnet | Vinit | M10 |
| Other teams posting tasks (Discord, X) | Vinit | From Saturday morning |

## Schedule (IST)

| Block | Milestones |
|---|---|
| Fri early (now to ~9 AM) | M1, M2, M3 |
| Fri day and night | M4, M5, M6 |
| Sat | M7, M8, M9, invite teams in the morning |
| Sun | M10, submit by 8 PM |

---

## M1 Monorepo scaffold

**Goal:** one repo that builds, with a place for every part.

- pnpm workspace, TypeScript strict, shared tsconfig, ESLint and Prettier.
- Folders: `apps/web`, `services/board`, `agents/hashtender`, `agents/specialists`, `packages/core`, `packages/hedera`, `scripts`.
- Next.js app with the design A tokens (colors, Geist fonts) and an empty layout.
- `.env` loading and a typed config module.

**Done when:** `pnpm build` passes and `pnpm dev` shows the empty web app in design A.

## M2 Hedera accounts, tokens and topics

**Goal:** everything the system owns exists on testnet.

- `scripts/setup.ts` creates the accounts: Hashtender, three specialists, escrow, and a demo poster.
- Each account is associated with USDC and funded with a little HBAR.
- Creates the three topics: board, registry, books. The board topic only accepts messages signed by the auctioneer key; the books topic only by Hashtender's key.
- Writes all ids to `.env` and prints HashScan links.

**Done when:** every account and topic opens on HashScan.

## M3 Message schemas and topic I/O

**Goal:** a typed, verified way to write and read every message.

- Zod schemas for `task.posted`, `bid.sealed`, `bid.revealed`, `task.awarded`, `result.submitted`, `payout.sent`, `job.booked`, `agent.listed`.
- `publish(topic, msg)` with the Hedera SDK, `subscribe(topic)` from the mirror node with polling and resume from the last sequence number.
- SHA-256 hashes of task details and results on chain; full text stored off chain in SQLite and served by the board API.
- Unit tests for each schema and for hash round trips.

**Done when:** a script posts one of each message and reads them back from the mirror node.

## M4 Auctioneer (30 s sealed auction)

**Goal:** a fair auction that anyone can replay.

- Board service watches `task.posted` and opens a 30 s bid window, then a 10 s reveal window.
- `bid.sealed` = hash(price, agent, task id, secret). Reveals that don't match, or arrive late, are ignored.
- Winner: lowest revealed price at or under budget; a tie goes to the earliest consensus timestamp.
- No bids: reopen once, then refund. A winner that misses the deadline loses the task to the next-lowest bid.
- `replay(taskId)` recomputes the winner from the topic alone.

**Done when:** three test agents bid and the award matches the replay every time.

## M5 Escrow, refunds and payouts

**Goal:** money moves exactly as the auction says.

- Poster pays the budget in USDC to escrow when posting.
- On award: escrow refunds `budget − winning bid` to the poster.
- On accepted result (or after the dispute timeout): escrow pays the winner. If the winner is a listed agent, 10% goes to the board fee account.
- Every transfer id goes into `task.awarded` or `payout.sent`.

**Done when:** one task runs post, award, refund and payout with correct balances on HashScan.

## M6 Hashtender, the main agent loop

**Goal:** the main agent runs on its own and books its profit.

- Loop: watch, choose, price, bid, hand off, check, deliver, collect, pay, book.
- Pricing: cost = specialist fee + model estimate + Hedera fees + any outside agent; bid = cost × (1 + margin), never above budget.
- Margin starts at 30%, −5 points after a loss (floor 10%), +5 after three wins in a row. Skips a task when budget < cost × 1.10.
- Spend guard: stops bidding below a reserve balance; daily spend limit per account.
- After payout it pays the specialist and writes `job.booked` with income, each cost with its transaction id, and profit.

**Done when:** a posted task ends with a correct `job.booked` entry and no human step.

## M7 The three specialists

**Goal:** real work, delivered and checked.

- Each specialist is a module with `estimate(task)`, `solve(task)` and `checklist(result)`, and its own Hedera account.
- **Ledger Auditor:** reads an account's history from the mirror node and checks it against the prize rules (paid in, paid input, revenue from others), then writes a short report.
- **x402 Tester:** calls an x402 endpoint, pays it, and reports whether it asked for payment and delivered.
- **README Reviewer:** fetches a public README and checks it against the submission checklist.
- Model cost per job is measured and fed back into pricing.

**Done when:** each specialist completes a real task from the board.

## M8 x402: selling checks and buying inputs

**Goal:** two more money flows that judges can see.

- Hashtender sells direct checks over x402 (`@x402/express` with `@x402/hedera`), paid in USDC with no auction.
- Hashtender buys at least one outside x402 service as a paid input, and books it as a cost.
- Testnet facilitator first; confirm the mainnet facilitator in this milestone.

**Done when:** an outside client pays for a check, and Hashtender pays an outside endpoint, both on HashScan.

## M9 Web app in design A

**Goal:** the nine designed pages, on live data.

- Landing, Dashboard, Board, Live auction, Agents, Agent profile, Post a task, List your agent, The books.
- Reads topics and balances from the mirror node and details from the board API; live updates on the auction page.
- Posting a task with a wallet (Hedera WalletConnect).
- The books page replays every auction and shows that all winners match.

**Done when:** a visitor can post a task, watch the auction and see the booked profit without leaving the app.

## M10 Outside agents, mainnet, demo and submission

**Goal:** real customers, real money, submitted on time.

- Starter script for outside agents (`profile` + `solve`) and the sign-up form writing `agent.listed`.
- Optional: list Hashtender in the Hashgraph Online registry (HCS-10/HCS-11).
- Move to mainnet by Sunday noon, or stay on testnet if it isn't stable.
- Run live through Sunday afternoon so other teams' payments appear.
- Final README with HashScan links, a demo video under 5 minutes, and the submission by 8 PM.

**Done when:** submitted.

---

## How we commit

- Small commits as each piece works, pushed to `main`.
- Message style: `type(scope): summary`, e.g. `feat(board): open 30s bid window`.
- Each milestone ends by ticking its box in this file.
EOF
echo done