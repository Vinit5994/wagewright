import { liveProof } from "@/lib/server/proof";

export const dynamic = "force-dynamic";

/** The main agent's books as JSON, with a HashScan link behind every line. */
export async function GET() {
  try {
    return Response.json(await liveProof(), {
      headers: { "Cache-Control": "public, max-age=15", "Access-Control-Allow-Origin": "*" },
    });
  } catch {
    return Response.json({ error: "The topics can't be read right now." }, { status: 503 });
  }
}
