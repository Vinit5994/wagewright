import type { ModelCall, Tools } from "./types.js";

/** Tools with canned pages and mirror answers, for tests. */
export function fakeTools(opts: {
  pages?: Record<string, string>;
  mirror?: Record<string, unknown>;
  answer?: string;
  cut?: boolean;
  responses?: Record<string, () => Response>;
}): Tools & { calls: ModelCall[] } {
  const calls: ModelCall[] = [];
  return {
    calls,
    async fetchText(url) {
      const text = opts.pages?.[url];
      return text === undefined ? { status: 404, text: "" } : { status: 200, text };
    },
    async mirror<T>(path: string) {
      if (!(path in (opts.mirror ?? {}))) throw new Error(`mirror: no fixture for ${path}`);
      return opts.mirror![path] as T;
    },
    async ask(call) {
      calls.push(call);
      return {
        text: opts.answer ?? "A clear README overall. Fix one: add a demo link near the top.",
        cut: opts.cut,
        price: "0.0011",
        tx: "0.0.9@1800000000.000000001",
      };
    },
    quote: () => "0.002",
    async request(url) {
      const r = opts.responses?.[`GET ${url}`];
      if (!r) throw new Error(`no fixture for ${url}`);
      return r();
    },
    async paidRequest(url) {
      const r = opts.responses?.[`PAID ${url}`];
      if (!r) throw new Error(`no paid fixture for ${url}`);
      return r();
    },
    network: "testnet",
    usdcTokenId: "0.0.429274",
    now: () => 1_800_000_000_000,
    sleep: async () => {},
  };
}
