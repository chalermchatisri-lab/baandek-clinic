function req(k: string): string {
  const v = process.env[k];
  if (!v) throw new Error(`Missing env: ${k}`);
  return v;
}
export const env = {
  supabaseUrl: req("SUPABASE_URL"),
  supabaseServiceKey: req("SUPABASE_SERVICE_ROLE_KEY"),
  lineToken: process.env.LINE_CHANNEL_ACCESS_TOKEN ?? "",
  lineSecret: process.env.LINE_CHANNEL_SECRET ?? "",
  liffId: process.env.LIFF_ID ?? "",
  // EMR cloud site for the LINE OA forms (ลงทะเบียนล่วงหน้า /r · เบิกนม /m), 10 Dec 2026
  emrPublicUrl: (process.env.EMR_PUBLIC_URL ?? "https://baandek-emr.pages.dev").replace(/\/$/, ""),
  fbPageToken: process.env.FB_PAGE_ACCESS_TOKEN ?? "",
  fbPageId: process.env.FB_PAGE_ID ?? "",
  fbVerifyToken: process.env.FB_VERIFY_TOKEN ?? "",
  geminiKey: process.env.GEMINI_API_KEY ?? "",
  // gemini-2.0-flash was shut down 1 Jun 2026 (Google deprecations page, checked 11 Dec 2026).
  geminiModel: process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite",
  geminiIntent: process.env.GEMINI_INTENT === "on",
  // OCR tries these in order when one is gone or busy (Yai 11 Dec 2026: keep spares).
  // GEMINI_MODELS="a,b,c" on Render replaces the list without a deploy.
  geminiOcrModels: (process.env.GEMINI_MODELS ?? "gemini-3.5-flash-lite,gemini-3.5-flash,gemini-3.8-flash")
    .split(",").map((m) => m.trim()).filter(Boolean),
  internalCronSecret: process.env.INTERNAL_CRON_SECRET ?? "",
  port: Number(process.env.PORT ?? 8080),
};
