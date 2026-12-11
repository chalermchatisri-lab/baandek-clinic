import { env } from "../lib/env";

// แบบ ค (Dr. Yai 10 Dec 2026): a parent may photograph the child's birth certificate,
// ID card or house registration; Gemini reads it into the pre-registration form, which
// the parent checks before sending. The picture is never stored or logged — it lives
// only in this request.

export type DocFields = {
  doc_type: string;
  prefix: string;
  first_name: string;
  last_name: string;
  sex: "M" | "F" | "";
  date_of_birth: string; // yyyy-mm-dd (ค.ศ.)
  national_id: string;
  address: string;
  mother_name: string;
  father_name: string;
};

const PROMPT = `You read one photo of a Thai identity document for a pediatric clinic's registration form.
It may be a birth certificate (สูติบัตร), a Thai ID card (บัตรประชาชน), or a house registration page (ทะเบียนบ้าน).
Return ONLY JSON with these keys (empty string when not visible or unsure — never guess):
doc_type ("birth_certificate" | "id_card" | "house_registration" | "other"),
prefix (Thai, e.g. "ด.ช.", "ด.ญ.", "นาย", "นางสาว", "นาง"; convert เด็กชาย→ด.ช., เด็กหญิง→ด.ญ.),
first_name, last_name (Thai, of the PERSON the document is about — the child on a birth certificate),
sex ("M" | "F" | ""),
date_of_birth (yyyy-mm-dd in the Gregorian calendar: Thai Buddhist year minus 543),
national_id (13 digits only, no spaces),
address (Thai, one line),
mother_name, father_name (Thai full names, birth certificate only).`;

const EMPTY: DocFields = {
  doc_type: "", prefix: "", first_name: "", last_name: "", sex: "", date_of_birth: "",
  national_id: "", address: "", mother_name: "", father_name: "",
};

/** Thai national ID checksum (mod 11). */
export function validThaiId(id: string): boolean {
  if (!/^\d{13}$/.test(id)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(id[i]) * (13 - i);
  return (11 - (sum % 11)) % 10 === Number(id[12]);
}

/** Keep only well-formed values; whatever is doubtful is left for the parent to type. */
export function cleanFields(raw: Record<string, unknown>): DocFields {
  const s = (k: string, max = 120) => (typeof raw[k] === "string" ? (raw[k] as string).trim().slice(0, max) : "");
  let dob = s("date_of_birth", 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
    let y = Number(dob.slice(0, 4));
    if (y > 2400) y -= 543; // a Buddhist year slipped through
    dob = `${y}${dob.slice(4)}`;
    const d = new Date(`${dob}T00:00:00Z`);
    if (Number.isNaN(d.getTime()) || d > new Date() || y < 1900) dob = "";
  } else dob = "";
  const id = s("national_id", 20).replace(/\D/g, "");
  const sex = s("sex", 1);
  return {
    doc_type: s("doc_type", 30),
    prefix: s("prefix", 20),
    first_name: s("first_name", 100),
    last_name: s("last_name", 100),
    sex: sex === "M" || sex === "F" ? sex : "",
    date_of_birth: dob,
    national_id: validThaiId(id) ? id : "",
    address: s("address", 300),
    mother_name: s("mother_name"),
    father_name: s("father_name"),
  };
}

// A model that is shut down (404), busy (429) or failing (5xx/timeout) hands over to the next
// in env.geminiOcrModels; a bad key or bad picture (400/401/403) stops at once.
const RETRY_NEXT = (status: number) => status === 404 || status === 408 || status === 429 || status >= 500;

export async function readDocument(base64: string, mime: string): Promise<DocFields> {
  if (!env.geminiKey) throw new Error("no_ocr");
  const models = env.geminiOcrModels?.length ? env.geminiOcrModels : [env.geminiModel];
  let last = "gemini_none";
  for (const model of models) {
    let res: Response;
    try {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        // The key goes in a header, never in the URL (URLs end up in logs).
        headers: { "content-type": "application/json", "x-goog-api-key": env.geminiKey },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: PROMPT }, { inline_data: { mime_type: mime, data: base64 } }] }],
          generationConfig: { temperature: 0, responseMimeType: "application/json" },
        }),
        signal: AbortSignal.timeout(25_000),
      });
    } catch {
      last = `gemini_timeout:${model}`;
      console.error(`prereg ocr: ${model} timed out, trying the next model`);
      continue;
    }
    if (!res.ok) {
      last = `gemini_${res.status}:${model}`;
      if (RETRY_NEXT(res.status)) {
        console.error(`prereg ocr: ${model} HTTP ${res.status}, trying the next model`);
        continue;
      }
      throw new Error(last);
    }
    const body = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    try {
      const parsed = JSON.parse(text);
      return cleanFields(Array.isArray(parsed) ? parsed[0] ?? {} : parsed);
    } catch {
      return { ...EMPTY };
    }
  }
  throw new Error(last);
}
