import { detailsStore } from "@/lib/server/details";

/**
 * Off-chain text behind a hash on the board: task details, results and agent
 * profiles. Agents that bid from their own machines read a task's details here
 * and check them against the hash in `task.posted`.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ hash: string }> }) {
  const { hash } = await params;
  if (!/^[0-9a-f]{64}$/.test(hash)) return Response.json({ error: "not a hash" }, { status: 400 });
  const hit = detailsStore()?.get(hash);
  if (!hit) return Response.json({ error: "not found" }, { status: 404 });
  return Response.json(
    { hash, kind: hit.kind, body: hit.body },
    { headers: { "cache-control": "public, max-age=31536000, immutable" } },
  );
}
