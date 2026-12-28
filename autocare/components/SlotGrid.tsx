"use client";

// 时段格（第二实现）：拉取 /api/slots 后逐格渲染剩余量；已满禁用，点击有余格可选中。
import { useEffect, useState } from "react";

type SlotInfo = { hour: number; capacity: number; remaining: number };
type Payload = { dealer_id: number; date: string; capacity: number; slots: SlotInfo[] };

function two(n: number): string {
  return String(n).padStart(2, "0");
}

export default function SlotGrid({
  dealerCode,
  date,
  onPick
}: {
  dealerCode: string;
  date: string;
  onPick?: (hour: number) => void;
}) {
  const [slots, setSlots] = useState<SlotInfo[]>([]);
  const [picked, setPicked] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    setPicked(null);
    const load = async () => {
      try {
        const resp = await fetch(`/api/slots?date=${date}`, {
          headers: { "X-Dealer": dealerCode }
        });
        const data = (await resp.json()) as Payload;
        if (!cancelled) setSlots(Array.isArray(data.slots) ? data.slots : []);
      } catch {
        if (!cancelled) setSlots([]);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [dealerCode, date]);

  return (
    <div className="slot-grid" data-testid="slot-grid">
      {slots.map((s) => {
        const full = s.remaining <= 0;
        return (
          <button
            key={s.hour}
            type="button"
            data-testid={`slot-cell-${s.hour}`}
            data-remaining={String(s.remaining)}
            disabled={full}
            aria-pressed={picked === s.hour}
            onClick={() => {
              if (full) return;
              setPicked(s.hour);
              onPick?.(s.hour);
            }}
          >
            {two(s.hour)}:00 {full ? "已满" : `余 ${s.remaining}`}
          </button>
        );
      })}
      {picked !== null ? (
        <div data-testid="selected-slot">已选 {two(picked)}:00 时段</div>
      ) : null}
    </div>
  );
}
