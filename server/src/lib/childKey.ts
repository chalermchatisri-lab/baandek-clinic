// กันจองซ้ำ (Dr. Yai, 13 Dec 2026): one LINE account booking the same child twice on the
// same day (seen 12 Dec: 09:15 and 11:00) wastes a slot. Siblings still book the same day,
// so the key is the child's name + surname, without prefix, nickname or spacing differences.
export function childKey(name: string): string {
  return name
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\s*\(.*\)\s*$/, "") // old free-text form: "ชื่อ นามสกุล (ชื่อเล่น)"
    .replace(/\s+น้อง\S*$/, "") // LIFF form appends " น้อง<ชื่อเล่น>"
    .replace(/^(ด\.ช\.|ด\.ญ\.|เด็กชาย|เด็กหญิง|น้อง)\s*/, "")
    .toLowerCase();
}
