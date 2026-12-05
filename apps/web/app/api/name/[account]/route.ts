import { snapshot } from "@/lib/server/data";
import { ensRecord } from "@/lib/server/names";
import { who } from "@/lib/view";

/**
 * The ENS name of a Hedera account, if it has one under this app's parent name
 * and the name, read live on Sepolia, points back at that account. Used to show
 * a connected wallet by its name.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ account: string }> }) {
  const { account } = await params;
  if (!/^\d+\.\d+\.\d+$/.test(account))
    return Response.json({ error: "not a Hedera account" }, { status: 400 });
  try {
    const snap = await snapshot();
    const w = who(snap.dir, account);
    if (!w.ens) return Response.json({ account });
    const rec = await ensRecord(snap.env, w.ens);
    return Response.json({ account, name: w.ens, verified: rec.account === account });
  } catch {
    return Response.json({ account });
  }
}
