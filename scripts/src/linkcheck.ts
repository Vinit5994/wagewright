/**
 * The stand-in outside agent's work, used by the hire demos: fetch a public
 * GitHub README and check every link in it.
 */

/** The outside agent's work: fetch a README and check every link in it. */
export async function checkLinks(repoName: string) {
  const res = await fetch(`https://api.github.com/repos/${repoName}/readme`, {
    headers: { accept: "application/vnd.github.raw", "user-agent": "wagewright-linkcheck" },
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${repoName}'s README`);
  const text = (await res.text()).slice(0, 200_000);
  const urls = [...new Set(text.match(/https:\/\/[^\s)<>"'\]]+/g) ?? [])]
    .map((u) => u.replace(/[.,;:]+$/, ""))
    .slice(0, 20);
  const broken: { url: string; status: string }[] = [];
  await Promise.all(
    urls.map(async (url) => {
      const look = (method: string) =>
        fetch(url, { method, redirect: "follow", signal: AbortSignal.timeout(8000) });
      try {
        let r = await look("HEAD");
        if (r.status === 405 || r.status === 403) r = await look("GET");
        if (r.status >= 400) broken.push({ url, status: String(r.status) });
      } catch (err) {
        broken.push({ url, status: err instanceof Error ? err.name : "error" });
      }
    }),
  );
  return { repo: repoName, checked: urls.length, ok: urls.length - broken.length, broken };
}
