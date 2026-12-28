"use client";

// 时段格（轮次一）：按门店与日期拉 /api/slots，逐格显示剩余量；
// 已满格禁用，点击有余格选中并回调 onPick。
import { useEffect, useState } from "react";

type Slot = { hour: number; capacity: number; remaining: number };
type SlotsBody = { dealer_id: number; date: string; capacity: number; slots: Slot[] };

export default function SlotGrid({
  dealerCode,
  date,
  onPick
}: {
  dealerCode: string;
  date: string;
  onPick?: (hour: number) => void;
}) {
  const [data, setData] = useState<SlotsBody | null>(null);
  const [selected, setSelected] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    setSelected(null);
    fetch(`/api/slots?date=${encodeURIComponent(date)}`, {
      headers: { "X-Dealer": dealerCode }
    })
      .then((r) => r.json())
      .then((b) => {
        if (alive) setData(b as SlotsBody);
      })
      .catch(() => {
        if (alive) setData(null);
      });
    return () => {
      alive = false;
    };
  }, [dealerCode, date]);

  const slots = data?.slots ?? [];
  return (
    <div className="slot-grid" data-testid="slot-grid">
      {slots.map((s) => {
        const full = s.remaining <= 0;
        const hh = String(s.hour).padStart(2, "0");
        return (
          <button
            key={s.hour}
            type="button"
            data-testid={`slot-cell-${s.hour}`}
            data-remaining={String(s.remaining)}
            disabled={full}
            aria-pressed={selected === s.hour}
            onClick={() => {
              if (full) return;
              setSelected(s.hour);
              onPick?.(s.hour);
            }}
          >
            {hh}:00 {full ? "已满" : `余 ${s.remaining}`}
          </button>
        );
      })}
      {selected != null ? (
        <div data-testid="selected-slot">
          已选时段：{String(selected).padStart(2, "0")}:00
        </div>
      ) : null}
    </div>
  );
}
