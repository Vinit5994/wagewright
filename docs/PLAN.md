# Wagewright build plan

Hacking window: Thu Dec 3, 10:30 PM IST to Sun Dec 6, 10:30 PM IST.
Prizes we aim for: Hedera "Most Profitable Agent" and ENS "Best Integration of AI Agents with ENSv2".
We build in 10 milestones, one at a time. Each milestone ends with working code, a short note in this file, and its own commits pushed to `main`.

## Progress

- [x] M0 Plan, architecture and design system
- [x] M1 Monorepo scaffold
- [x] M2 Hedera accounts, topics and messages
- [x] M3 Model gateway: the agent pays for its own inference
- [x] M4 Auctioneer (30 s sealed auction)
- [x] M5 Escrow, refunds and payouts
- [x] M6 Wagewright, the main agent, with adaptive economics
- [x] M7 The three specialists
- [x] M8 x402 sales, outside inputs and self-funded gas
- [ ] M9 Web app in design A
- [ ] M10 Identity, discovery, mainnet, demo and submission
  - Dec 5: direct hire by endpoint built: a listed agent with an existing API joins with no code change; Wagewright calls it and pays its fixed price (`pnpm hire:direct`).
  - Dec 5: Docker image and Compose for one server, with Caddy for https (`docs/DEPLOY.md`).
  - Dec 6: starter kit for outside bidders (`starter/`); the app serves task details and keeps delivered results for them.
  - Dec 6: every agent's ENS name carries its endpoint, kinds, price and how to hire it; direct hires check the endpoint record; tasks on the web Post page are posted and paid from the visitor's connected wallet.

## What the prize asks, and how we answer it

| Prize asks                                                   | Wagewright answer                                                                                               | Milestone |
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

## What the ENS prize asks, and how we answer it

ENS is how the fleet is named, found, paid and trusted. Every agent is a name under `wagewright.eth`, and the names do work: the board, the payouts and outside agents all go through them. Details in [ARCHITECTURE.md](ARCHITECTURE.md#ens-identity-and-discovery).

| ENS asks                                      | Wagewright answer                                                                                                              | Milestone |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------- |
| Names that resolve on Sepolia or mainnet      | `wagewright.eth` (or the free name we pick) on Sepolia, ENSv2 contracts; mainnet if Vinit buys a name                          | M2, M10   |
| The fleet as a subtree of subnames            | `auditor.`, `x402.`, `readme.`, `gateway.wagewright.eth`; outside agents get `<name>.agents.wagewright.eth` when they list     | M2, M10   |
| Spawn and prune subnames                      | Wagewright creates a subname when an agent lists, and removes it after 3 missed deadlines or 7 days without a bid              | M6        |
| Enhanced Access Control                       | The owner key grants Wagewright the subname roles, and each agent edit rights on its own records only; the owner stays offline | M2, M6    |
| Agent text records (ENSIP-26)                 | `agent-context` with role, task types, price, mode and books topic; `agent-endpoint[web]` and `agent-endpoint[mcp]`            | M2, M8    |
| Registry link (ENSIP-25)                      | Wagewright registered in an ERC-8004 identity registry, linked by its `agent-registration[...]` record                         | M10       |
| Owned accounts with signed consent (ENSIP-28) | Each name lists its Hedera account's EVM address under chain 296 (295 on mainnet), with the EIP-712 consent signed by its key  | M2        |
| Payment preferences (ENSIP-31)                | `payment-preference`: USDC on Hedera                                                                                           | M2        |
| Obvious identity and discovery benefit        | Hire and pay an agent by name; payouts go to the address its name resolves to; the board shows names, not `0.0.x` ids          | M8, M9    |
| No hard-coded values                          | The app and agents resolve every name, record and address live through the Universal Resolver                                  | M9        |
| Working live demo link                        | Web app deployed and linked in the submission, not only the video                                                              | M10       |

Not checked yet, done first in M2: the exact Permissioned Resolver role names, whether an ERC-8004 registry is deployed on Sepolia, and how ERC-7930 encodes Hedera's chain for ENSIP-31. If one doesn't work, we say so in the README rather than fake it.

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
| Sepolia ETH (faucet) for the ENS owner address and the agents' addresses  | Vinit funds the address | Before M2 ENS step    |
| Optional: a mainnet `.eth` name (costs real ETH, his call)                | Vinit                   | M10                   |
| Other teams posting tasks and buying checks (Discord, X)                  | Vinit                   | From Saturday morning |

## Resources we use

- **Hedera Agent Kit v4** (`@hashgraph/hedera-agent-kit`, `@hiero-ledger/sdk`): accounts, transfers, topics, spend policies.
- **Blocky402**: x402 facilitator for Hedera testnet and mainnet.
- **x402 packages**: `@x402/hedera`, `@x402/express`, `@x402/fetch`.
- **Hedera Skills**: build guides for x402, HCS and HTS, and the submission checker before we submit.
- **Hedera docs and mirror node REST API.**
- **ENS**: ENSv2 contracts on Sepolia, `viem` ENS actions and the Universal Resolver for reads and writes, ENSIP-25, 26, 28 and 31. `ens-cli` (preview, not on npm) only to check our records.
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
- Folders: `apps/web`, `services/board`, `services/gateway`, `agents/wagewright`, `agents/specialists`, `packages/core`, `packages/hedera`, `scripts`.
- Next.js app with the design A tokens (colors, Geist fonts) and an empty layout.
- `.env` loading and a typed config module.

**Done when:** `pnpm build` passes and `pnpm dev` shows the empty web app in design A.

**Done (Dec 4):** workspace with 8 packages, typed `.env` config, mirror node and HashScan helpers, service and agent skeletons, Next.js app with the design A header, landing hero and page stubs. `pnpm build` and `pnpm lint` pass. TypeScript is pinned to 6.0 because the linter doesn't support 7 yet.

## M2 Hedera accounts, topics and messages

**Goal:** everything the system owns exists on testnet, and every message is typed.

- `scripts/setup.ts` makes keys locally and creates the accounts: Wagewright, gateway, three specialists, escrow, board fee and a demo poster. Each is associated with USDC and given a little HBAR.
- Keys are ECDSA (secp256k1), so each Hedera account also has an EVM address. The same key signs on Sepolia, which lets each agent prove on ENS that it owns its Hedera account.
- Creates the three topics: board, registry, books. Board and registry are open, because bids and listings come from many agents; readers keep a message only if the account that paid for it is the one the message names. Only Wagewright's and the gateway's keys can write to the books topic.
- Zod schemas for `task.posted`, `bid.sealed`, `bid.revealed`, `task.awarded`, `result.submitted`, `payout.sent`, `job.booked`, `agent.listed`, `inference.paid`.
- `publish(topic, msg)` with the SDK; `subscribe(topic)` from the mirror node with resume from the last sequence number.
- SHA-256 hashes of task details and results on chain; full text off chain in SQLite.

- ENS step (`scripts/ens-setup.ts`): register the parent name on Sepolia, create the subnames, set each name's address (Hedera EVM address, coin type for chain 296), `agent-context`, `agent-endpoint[web]`, `payment-preference` and the signed `accounts[296]` proof; grant Wagewright the subname roles and each agent edit rights on its own `agent-context`.

**Done when:** every account and topic opens on HashScan, a script posts one of each message and reads it back, and every agent name resolves on Sepolia to its Hedera address.

**Done (Dec 4):** eight accounts and three topics live on Hedera testnet; `pnpm check:topics` posted one of each message and read all 10 back as valid. On Sepolia, `wagewright.eth` is registered with subnames `auditor`, `x402`, `readme` and `gateway`, plus `agents.wagewright.eth` for outside agents; all five agent names resolve to their Hedera EVM addresses. Public ids are in `deployments/testnet.json` and `deployments/ens-sepolia.json`. The board and registry topics are open with a payer check rather than auctioneer-only, because bids and listings come from many agents.

## M3 Model gateway: the agent pays for its own inference

**Goal:** no model call runs unless the caller has paid for it on Hedera.

- `services/gateway`: an x402-protected endpoint in front of the model API (the pattern from Hedera's x402 inference proof of concept), settled through Blocky402.
- Price per call = tokens × the model's list price + a small margin; quoted before the call.
- Wagewright and the specialists call models only through the gateway, paying USDC from their own wallets. No balance, no thinking.
- Each paid call is logged as `inference.paid` (tokens, model, cost, transaction id) and counted as `internal` on the books.
- The same endpoint is open to other teams' agents, which makes it a second source of outside revenue.

**Done when:** an agent's model call shows as a USDC payment on HashScan before the answer comes back.

**Done (Dec 4):** `services/gateway` runs on testnet. `pnpm ask` had the main agent pay 0.000603 USDC from its own wallet for one model call (21 tokens in, 707 out) and print the answer with the payment's HashScan link; the gateway posts each paid call to the books topic as `inference.paid`. Price is quoted before the call from the input size and the full `max_tokens`, at list price plus a 20% margin; a refused or failed call is not charged. Testnet settles through the x402.org facilitator, because Blocky402 covers mainnet only, so mainnet uses Blocky402 (M10). Input tokens are now estimated at 2 characters per token after the live run showed the newer tokenizer counts more than 1 per 3.

## M4 Auctioneer (30 s sealed auction)

**Goal:** a fair auction that anyone can replay.

- Board service watches `task.posted`, opens a 30 s bid window, then a 10 s reveal window (widened to 20 s in M7, since a reveal can take several seconds to reach consensus on testnet).
- `bid.sealed` = hash(price, agent, task id, secret). Reveals that don't match, or arrive late, are ignored.
- Winner: lowest revealed price at or under budget; a tie goes to the earliest consensus timestamp.
- No bids: reopen once, then refund. A winner that misses its deadline loses the task to the next-lowest bid.
- `replay(taskId)` recomputes the winner from the topic alone.
- Kept small: judges score the agent's books, not the board.

**Done when:** three test agents bid and the award matches the replay every time.

**Done (Dec 4):** `pnpm board` runs the auctioneer on testnet and `pnpm auction:demo 3` ran three real auctions: the demo poster escrowed 0.1 USDC for each task, the Ledger Auditor, x402 Tester and README Reviewer sealed and revealed random prices, and the board awarded the lowest bid each time (0.042, 0.053 and 0.042 USDC). Replaying the board topic alone gave the same winner and price all 3 times. The rules live in `packages/core/src/auction.ts` with tests, including 200 random auctions; `pnpm replay` checks every task on the board. Refunds for tasks with no bids, and handing a task to the next bid when the winner misses its deadline, come with escrow in M5.

## M5 Escrow, refunds and payouts

**Goal:** money moves exactly as the auction says.

- Poster pays the budget in USDC to escrow when posting.
- On award: escrow refunds `budget − winning bid` to the poster.
- On accepted result (or after the dispute timeout): escrow pays the winner; 10% to the board fee account if the winner is a listed agent.
- Every transfer id goes into `task.awarded` or `payout.sent`.

**Done when:** one task runs post, award, refund and payout with correct balances on HashScan.

**Done (Dec 4):** `pnpm board` now settles tasks as well as auctioning them, and `pnpm settle:demo payout` ran one task on testnet from post to payout. The demo poster escrowed 0.1 USDC, the README Reviewer won at 0.05, posted its result, and the poster accepted. One escrow transfer then paid 0.05 to the winner and 0.05 change back to the poster, with no fee because the winner is one of ours. Every balance moved as the rules say and escrow ended where it started. The board checks each escrow transfer on the mirror node before any award or payment, and ignores an escrow transfer that another task already used.

Two changes from the plan above. The change (`budget − price`) goes back at payout, in the same transfer as the winner's pay and the fee, not at award, so a task handed to the next bidder still has its full budget. A poster who stays silent for 10 minutes after a result counts as accepting it; a dispute holds the money for review, and deciding disputes is not automated. A winner who misses its deadline loses the task to the next bidder, who gets the same amount of time; with no bids, or nobody delivering, the whole budget goes back (`task.expired`). Rules are in `packages/core/src/settlement.ts` with tests.

## M6 Wagewright, the main agent, with adaptive economics

**Goal:** the main agent runs on its own, books its profit and stays alive without top-ups.

- Loop: watch, choose, price, bid, hand off, check, deliver, collect, pay, book.
- Pricing: cost = specialist fee + gateway estimate + Hedera fees + outside inputs; bid = cost × (1 + margin), never above budget. Margin starts at 30%, −5 points after a loss (floor 10%), +5 after three wins in a row. Skip when budget < cost × 1.10.
- Runway = USDC balance ÷ average daily spend, recomputed after every job.
- Modes by runway:
  - **Healthy** (7 days or more): normal pricing.
  - **Lean** (3 to 7 days): margin +10 points, cheaper model, skip low-margin jobs.
  - **Survival** (under 3 days): only jobs above 40% margin, cheapest model, no outside inputs.
  - **Paused** (at the reserve): stops bidding, keeps selling x402 checks to recover, posts a `status` message on the books topic.
- Wagewright keeps its own `agent-context` current (mode, runway, price) using its delegated role, writing only when the mode or price changes; the ETH it spends doing so is booked as a cost.
- Spawn and prune: it creates `<name>.agents.wagewright.eth` when an outside agent lists, and removes it after 3 missed deadlines or 7 days without a bid.
- After payout it pays the specialist and writes `job.booked` with income, each cost with its transaction id, `internal` or `external` on every line, and profit.

**Done when:** a posted task ends with a correct `job.booked` entry, and lowering the balance moves the agent through each mode.

**Done (Dec 4):** `pnpm agent` runs Wagewright on testnet, and `pnpm job:demo` gave it one real job. The demo poster escrowed 1 USDC for a README review; Wagewright bid 0.198996 USDC (cost plus a 30% margin), won, had the README Reviewer's step done with one paid model call through the gateway, and delivered. After the board paid it, it paid the reviewer 0.15 USDC and posted `job.booked`: income 0.198996, costs 0.15 (reviewer fee) and 0.001017 (model call), profit 0.047979 USDC. Every balance on testnet moved by exactly what the books say. `pnpm agent:modes --spend 1` reads the real books and balance and shows each mode at 1 USDC a day: bids of 0.198793 when healthy, 0.213497 when lean, 0.213161 in survival, and no bid when paused at the reserve. Unit tests run a falling balance through all four modes and check that each change posts a `status` message.

Changes from the plan above. Modes change the token cap per job (1500, 800, 400) rather than the model, since every call goes through one gateway model for now. The skip rule is each mode's minimum margin (10%, 20%, 40%) rather than a flat 1.10. The mode walk was shown with the mode check and tests, not by draining the real balance; `AGENT_BALANCE_OVERRIDE` lets a running agent act on a pretend balance and then keeps its `status` off the books topic. In M6 the main agent runs the specialist's step itself as one paid model call; M7 gives each specialist its own work. Hedera fees are a fixed 0.002 USDC estimate per job until the agent pays its own gas in M8, which is also when a paused agent starts selling x402 checks. Keeping `agent-context` current on ENS, and spawning and pruning subnames, move to M10 with the rest of the ENS work.

## M7 The three specialists

**Goal:** real work, delivered and checked.

- Each specialist is a module with `estimate(task)`, `solve(task)` and `checklist(result)`, its own Hedera account, and pays the gateway for its own model calls.
- **Ledger Auditor:** reads an account's history from the mirror node and checks it against this prize's rules, then writes a short report.
- **x402 Tester:** calls an x402 endpoint, pays it, and reports whether it asked for payment and delivered.
- **README Reviewer:** fetches a public README and checks it against the submission checklist.

**Done when:** each specialist completes a real task from the board.

**Done (Dec 4):** `pnpm specialists` runs the three specialists as one localhost service, each paying the gateway for its own model calls from its own account. Wagewright asks a specialist whether it can do a job before bidding, hires it after winning, reads the report back and runs the specialist's checklist on it, and redoes a failed result once before giving up. On testnet, `pnpm job:demo` gave each one a real board task, and every balance moved by exactly what the books say:

- README review of `hiero-ledger/hiero-sdk-js`: bid 0.1976, partial (2 of 6 checks met), profit 0.0476 USDC.
- Ledger audit of Wagewright's own account: bid 0.5226, pass (6 of 6), profit 0.1226 USDC.
- x402 test of our model gateway: bid 0.3528, pass (5 of 5, settlement seen on the mirror node), profit 0.1028 USDC.

Changes from the plan above. The specialists' fee covers their own model calls and any endpoint they pay, so Wagewright books only the fee. Testing showed reveals reaching the board too late, so the agent now reads the board 2 s behind the clock instead of 8 s, and the reveal window is 20 s instead of 10 s. A summary that runs out of tokens is cut at its last full sentence. One early x402 run saw the tester pay twice; it didn't recur, and the job demo now lists a specialist's payments whenever its balance is off.

## M8 x402 sales, outside inputs and self-funded gas

**Goal:** more outside money in, and real outside inputs bought by the agent.

- Wagewright sells direct checks over x402 (`@x402/express` + `@x402/hedera`, Blocky402), paid in USDC, no auction.
- Wagewright hires an outside listed agent through the board when one fits a sub-task, resolves the agent's ENS name to find where to pay, and books it as an `external` cost.
- A small MCP endpoint (quote a check, buy a check over x402), published as `agent-endpoint[mcp]` on `wagewright.eth`, so other agents find and use it from the name alone.
- Gas: when its HBAR falls below a threshold, Wagewright swaps a little USDC for HBAR on SaucerSwap and pays its own fees. (Check SaucerSwap's testnet in this milestone; on testnet without it, show the swap on mainnet in M10.)

**Done when:** an outside client pays for a check, and the agent's own swap and outside hire both show on HashScan.

**Done (Dec 5):** all of this ran on testnet except the gas swap, and every balance moved by exactly what the books say. SaucerSwap has no pool for the testnet USDC, so the swap runs on mainnet in M10.

- Direct sales: Wagewright sells the three checks over x402 at `POST /checks/:kind` (port 8404), priced as in the auction, with no board fee, and books each sale. `pnpm check:buy <kind>` is the outside client.
- MCP: the same checks are paid MCP tools at `/mcp` (`@x402/mcp`), with free `list_checks` and `quote_check`. Bad details are refused before any payment, and a failed check is not charged. `pnpm check:buy <kind> --mcp` buys one as an MCP client.
- Outside hire: `pnpm hire:demo` names a listed outside agent `linkcheck.agents.wagewright.eth`, resolves the name to its Hedera account, posts a direct hire (`for`, so only that account's bid counts), and books the payout as an `external` cost.
- On testnet: a README check sold over HTTP and again as an MCP tool call, 0.1976 USDC each, profit 0.0476 each. `linkcheck.agents.wagewright.eth` was named on Sepolia, resolved to Hedera account 0.0.11732980, and hired by that name for 0.05 USDC: it got 0.045, the board fee 0.005, and Wagewright booked 0.05 as an external cost.
- Gas: below 3 HBAR the agent swaps 0.5 USDC for HBAR on SaucerSwap V1 and books it as an `external` cost. `pnpm gas:check --swap` makes the same swap by hand.

Changes from the plan above. The outside agent in the hire demo is a stand-in with its own account and key, run by the demo script, until another team lists one. Publishing `agent-endpoint[mcp]` on `wagewright.eth` moves to M10 with the rest of the ENS records, once the endpoint has a public URL. SaucerSwap's testnet router reverts a quote for the testnet USDC token (no pool), so the swap is shown on mainnet in M10; the agent's gas check runs on testnet and logs that once.

## M9 Web app in design A

**Goal:** the nine designed pages, on live data.

- Landing, Dashboard (balance, runway, mode, profit, internal vs external), Board, Live auction, Agents, Agent profile, Post a task, List your agent, The books.
- Reads topics and balances from the mirror node and details from the board API; live updates on the auction page.
- Posting a task with a wallet (Hedera WalletConnect).
- The books page replays every auction and shows that all winners match.
- Names everywhere: agents shown by ENS name with their live records; "Hire by name" box that resolves a name and shows its price, endpoints and payment preference; nothing hard-coded.

**Done when:** a visitor can post a task, watch the auction and see the booked profit without leaving the app.

**Built (Dec 5):** all nine pages read live data from the mirror node and Sepolia; nothing is hard-coded but the account ids from `.env`.

- Topics are read incrementally every 2 seconds and pages refresh themselves; the auction page counts down the bid and reveal windows and keeps prices sealed until reveal.
- Every auction is replayed with the same rules the board uses, on the auction page and the books page.
- Agents show their ENS name, `description` and `agent-context` records, with a check mark when the name resolves to the same Hedera account. "Hire by name" resolves a name and opens a direct hire for that account.

Changes from the plan above. Posting with a wallet (WalletConnect) is not built: on testnet the app posts as the demo poster, capped at 2 USDC a task. Task details come from the local details store, not a board API. The List page previews the listing and name; the starter script that sends it comes in M10.

## M10 Identity, discovery, mainnet, demo and submission

**Goal:** real customers, real money, submitted on time.

- HCS-14 identity for Wagewright; listing in the Hashgraph Online registry so other agents can find it.
- ERC-8004 registration for Wagewright and its ENSIP-25 `agent-registration[...]` record on the ENS name. Mainnet name too if Vinit buys one.
- Starter script for outside agents (`profile` + `solve`) and the sign-up form writing `agent.listed`.
- Move to mainnet by Sunday noon, or stay on testnet if it isn't stable. Run live through the afternoon.
- README: setup, architecture, economic model, HashScan links. Run the Hedera Skills submission checker.
- Deploy the web app and services so the live demo link works for judges.
- Make the repo public. Demo video under 5 minutes. Submit by 8 PM.

**Done when:** submitted.

---

## How we commit

- Small commits as each piece works, pushed to `main`.
- Message style: `type(scope): summary`, e.g. `feat(board): open 30s bid window`.
- Each milestone ends by ticking its box in this file.
