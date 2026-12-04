import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Fetch for addresses that come from task posts, which anyone can write. Only
 * https to public addresses, or one of the origins listed in `allow` (such as our
 * own gateway), with a time limit and a size limit, and redirects re-checked.
 */
export interface SafeFetchOptions {
  allow?: readonly string[];
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
}

export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith("::ffff:")) return isPrivateAddress(v6.slice(7));
  return (
    v6 === "::" ||
    v6 === "::1" ||
    v6.startsWith("fc") ||
    v6.startsWith("fd") ||
    v6.startsWith("fe8") ||
    v6.startsWith("fe9") ||
    v6.startsWith("fea") ||
    v6.startsWith("feb") ||
    v6.startsWith("ff")
  );
}

/** Why a URL may not be fetched, or undefined when it may. */
export async function refuseUrl(
  raw: string,
  allow: readonly string[] = [],
): Promise<string | undefined> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "not a valid URL";
  }
  if (allow.includes(url.origin)) return undefined;
  if (url.protocol !== "https:") return "only https addresses";
  if (url.username || url.password) return "no credentials in the address";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) {
    return "not a public address";
  }
  const addrs = isIP(host)
    ? [{ address: host }]
    : await lookup(host, { all: true }).catch(() => []);
  if (addrs.length === 0) return "host not found";
  if (addrs.some((a) => isPrivateAddress(a.address))) return "not a public address";
  return undefined;
}

export function safeFetch(opts: SafeFetchOptions = {}): typeof fetch {
  const { allow = [], timeoutMs = 15_000, maxBytes = 256_000, maxRedirects = 3 } = opts;
  const run = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    let url = request.url;
    for (let hop = 0; ; hop++) {
      const why = await refuseUrl(url, allow);
      if (why) throw new Error(`Refused ${new URL(url).origin}: ${why}`);
      const res = await fetch(new Request(url, request), {
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const next = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && next) {
        if (hop >= maxRedirects) throw new Error("Too many redirects");
        url = new URL(next, url).toString();
        continue;
      }
      return limitBody(res, maxBytes);
    }
  };
  return run as typeof fetch;
}

/** The same response, with its body cut off past `maxBytes`. */
async function limitBody(res: Response, maxBytes: number): Promise<Response> {
  if (!res.body) return res;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error(`Response over ${Math.round(maxBytes / 1000)} KB`);
    }
    chunks.push(value);
  }
  return new Response(Buffer.concat(chunks), {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}
