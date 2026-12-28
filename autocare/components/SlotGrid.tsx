"use client";

// 时段格区域（轮次零预留）：本周期的容量与整点余量还没接入，
// /api/slots 与真实渲染将在轮次一的变更单里落地。
export default function SlotGrid({
  dealerCode,
  date
}: {
  dealerCode: string;
  date: string;
  onPick?: (hour: number) => void;
}) {
  return (
    <div className="slot-grid" data-testid="slot-grid">
      <span className="muted">
        {dealerCode} · {date} 时段余量暂未接入
      </span>
    </div>
  );
}
