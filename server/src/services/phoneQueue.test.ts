import { describe, it, expect, vi } from "vitest";

const rpc = vi.fn();
vi.mock("../lib/supabase", () => ({ admin: { schema: () => ({ rpc }) } }));
vi.mock("../lib/env", () => ({ env: { emrPublicUrl: "https://emr.example" } }));

const { QUEUE_CMD, buildQueueReply, buildQueueStatusReply, queueLines } = await import("./phoneQueue");

const NOW = Date.parse("2026-12-11T10:00:00Z");
const fresh = "2026-12-11T09:59:30Z";

describe("QUEUE_CMD", () => {
  it("matches the QR text and the button text", () => {
    expect("📱 ติดตามคิว #a1b2c3d4e5f6a7b8".match(QUEUE_CMD)?.[1]).toBe("a1b2c3d4e5f6a7b8");
    expect("เช็คคิว #a1b2c3d4".match(QUEUE_CMD)?.[1]).toBe("a1b2c3d4");
  });
  it("ignores ordinary chat and bad tokens", () => {
    expect("ติดตามคิว".match(QUEUE_CMD)).toBeNull();
    expect("เช็คคิว #abc".match(QUEUE_CMD)).toBeNull();
    expect("อยากเช็คคิว #a1b2c3d4 ค่ะ".match(QUEUE_CMD)).toBeNull();
    expect("เช็คคิว #a1b2;drop".match(QUEUE_CMD)).toBeNull();
  });
});

describe("queue reply", () => {
  it("waiting: number, ahead, and both buttons with the token", () => {
    const m = buildQueueReply("tok12345", { found: true, n: 32, station: "registered", ahead: 5, updated_at: fresh }, NOW);
    expect(m.text).toContain("คิวของคุณ: 32");
    expect(m.text).toContain("ก่อนหน้าอีก 5 คิว");
    const items = (m as { quickReply: { items: { action: { text?: string; uri?: string } }[] } }).quickReply.items;
    expect(items[0]?.action.text).toBe("เช็คคิว #tok12345");
    expect(items[1]?.action.uri).toBe("https://emr.example/q/tok12345?openExternalBrowser=1");
  });
  it("thresholds match the phone page: 3 before screening, 2 before the doctor", () => {
    expect(queueLines({ found: true, n: 1, station: "registered", ahead: 3, updated_at: fresh }).head).toContain("ใกล้ถึงคิว");
    expect(queueLines({ found: true, n: 1, station: "registered", ahead: 4, updated_at: fresh }).head).toBe("รอคัดกรอง");
    expect(queueLines({ found: true, n: 1, station: "registered", ahead: 0, updated_at: fresh }).head).toContain("ถึงคิวคัดกรอง");
    expect(queueLines({ found: true, n: 1, station: "waiting_exam", ahead: 2, updated_at: fresh }).head).toContain("ใกล้ถึงคิวพบแพทย์");
    expect(queueLines({ found: true, n: 1, station: "waiting_exam", ahead: 3, updated_at: fresh }).head).toBe("รอพบแพทย์");
    expect(queueLines({ found: true, n: 1, station: "in_exam", ahead: null, updated_at: fresh }).head).toContain("ถึงคิวพบแพทย์");
  });
  it("not found or done: no buttons", () => {
    expect("quickReply" in buildQueueReply("tok12345", { found: false }, NOW)).toBe(false);
    expect("quickReply" in buildQueueReply("tok12345", { found: true, n: 3, station: "done", ahead: null, updated_at: fresh }, NOW)).toBe(false);
  });
  it("warns when the clinic has not sent for 3 minutes", () => {
    const m = buildQueueReply("tok12345", { found: true, n: 3, station: "registered", ahead: 5, updated_at: "2026-12-11T09:50:00Z" }, NOW);
    expect(m.text).toContain("ข้อมูลอาจไม่เป็นปัจจุบัน");
  });
  it("RPC error: a polite fallback, never silence", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "boom" } });
    const m = await buildQueueStatusReply("tok12345");
    expect(m.text).toContain("เช็คคิวไม่ได้ชั่วคราว");
  });
});
