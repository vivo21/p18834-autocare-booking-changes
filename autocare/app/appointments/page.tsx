"use client";

import { useCallback, useEffect, useState } from "react";

type Appt = {
  id: number;
  plate: string;
  start_at: string;
  end_at: string;
  status: string;
  payable_cents: number;
  refunded_cents: number;
};

const STATUS_LABEL: Record<string, string> = {
  confirmed: "已确认",
  completed: "已竣工",
  cancelled: "已取消",
  no_show: "爽约"
};

export default function AppointmentsPage() {
  const [dealerCode, setDealerCode] = useState("AC-BJ01");
  const [date, setDate] = useState("2027-03-01");
  const [items, setItems] = useState<Appt[]>([]);
  const [total, setTotal] = useState(0);
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    const r = await fetch(`/api/appointments?date=${date}&page=1&page_size=20`, {
      headers: { "X-Dealer": dealerCode }
    });
    if (!r.ok) {
      setItems([]);
      setTotal(0);
      return;
    }
    const body = await r.json();
    setItems(body.items ?? []);
    setTotal(body.total ?? 0);
  }, [dealerCode, date]);

  useEffect(() => {
    void load();
  }, [load]);

  async function cancel(id: number) {
    setMsg("");
    const r = await fetch(`/api/appointments/${id}/cancel`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Dealer": dealerCode },
      body: "{}"
    });
    const body = await r.json();
    if (!r.ok) {
      setMsg(`取消失败（${r.status} ${body.error ?? ""}）`);
      return;
    }
    setMsg(`已取消 #${id}，退款 ¥${(body.refund_cents / 100).toFixed(2)}`);
    await load();
  }

  return (
    <section>
      <h1>预约管理</h1>
      <div className="card">
        <div className="grid">
          <div className="field">
            <label>门店 code</label>
            <input value={dealerCode} onChange={(e) => setDealerCode(e.target.value)} />
          </div>
          <div className="field">
            <label>日期（UTC）</label>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
        <div className="muted">共 {total} 条</div>
      </div>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>车牌</th>
              <th>开始</th>
              <th>状态</th>
              <th>应付</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {items.map((a) => (
              <tr key={a.id} data-testid="appointment-row">
                <td>{a.id}</td>
                <td>{a.plate}</td>
                <td>{a.start_at}</td>
                <td>
                  <span className={`badge badge-${a.status}`}>{STATUS_LABEL[a.status] ?? a.status}</span>
                </td>
                <td>¥{(a.payable_cents / 100).toFixed(2)}</td>
                <td>
                  {a.status === "confirmed" ? (
                    <button type="button" className="ghost" onClick={() => void cancel(a.id)}>
                      取消
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {msg ? <p className="muted">{msg}</p> : null}
      </div>
    </section>
  );
}
