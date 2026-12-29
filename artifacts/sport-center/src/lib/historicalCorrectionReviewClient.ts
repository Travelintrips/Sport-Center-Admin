/** Read-only preview transport. Server remains authoritative for access. */
export async function readHistoricalCorrectionPreview(
  memberId: number,
  origin: string,
  apiBase: string,
  getHeaders: () => HeadersInit,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
): Promise<unknown> {
  if (memberId !== 80 || signal.aborted) return null;
  try {
    const url = new URL(
      apiBase.replace(/\/+$/, "") + "/memberships/" + memberId + "/historical-correction-projection-review-preview",
      origin,
    );
    if (url.origin !== origin || url.username || url.password ||
        url.search || url.hash) return null;
    const response = await transport(url, {
      method: "GET",
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      headers: getHeaders(),
      signal,
    });
    if (!response.ok || signal.aborted) return null;
    const packet: unknown = await response.json();
    return signal.aborted ? null : packet;
  } catch {
    return null;
  }
}
