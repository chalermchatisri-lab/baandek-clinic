// ยกเลิกจองของฉัน (Dr. Yai, 13 Dec 2026): the LIFF page sends its LINE access token, never a
// bare userId — LINE itself says whose token it is, so nobody can list or cancel another
// family's bookings by typing an id. The token must belong to this OA's LIFF channel
// (the channel id is the part of LIFF_ID before the dash).

type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export function liffChannelId(liffId: string): string {
  return liffId.split("-")[0] ?? "";
}

/** The LINE userId behind a LIFF access token, or null if LINE does not vouch for it. */
export async function lineUserFromAccessToken(
  token: unknown,
  channelId: string,
  fetchFn: FetchFn = fetch
): Promise<string | null> {
  if (typeof token !== "string" || token.length < 20 || token.length > 4000) return null;
  try {
    const v = await fetchFn(`https://api.line.me/oauth2/v2.1/verify?access_token=${encodeURIComponent(token)}`);
    if (!v.ok) return null;
    const info = (await v.json()) as { client_id?: string; expires_in?: number };
    if (!channelId || info.client_id !== channelId || !(Number(info.expires_in) > 0)) return null;
    const p = await fetchFn("https://api.line.me/v2/profile", { headers: { Authorization: `Bearer ${token}` } });
    if (!p.ok) return null;
    const profile = (await p.json()) as { userId?: string };
    return typeof profile.userId === "string" && profile.userId.startsWith("U") ? profile.userId : null;
  } catch {
    return null;
  }
}

/** Today in Bangkok as YYYY-MM-DD (the server runs on UTC). */
export function bangkokToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 7 * 3600_000).toISOString().slice(0, 10);
}
