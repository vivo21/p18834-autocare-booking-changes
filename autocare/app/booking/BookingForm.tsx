"use client";

import { useEffect, useState } from "react";
import SlotGrid from "../../components/SlotGrid";

type Dealer = { id: number; code: string; name: string; city: string; slot_capacity: number };
type Pkg = { id: number; code: string; name: string; duration_hours: number; labor_rate_cents: number; base_parts_cents: number };
type Addon = { id: number; code: string; name: string; price_cents: number };

export default function BookingForm() {
  const [dealers, setDealers] = useState<Dealer[]>([]);
  const [packages, setPackages] = useState<Pkg[]>([]);
  const [addons, setAddons] = useState<Addon[]>([]);
  const [dealerCode, setDealerCode] = useState("AC-BJ01");
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [plate, setPlate] = useState("");
  const [packageId, setPackageId] = useState<number>(1);
  const [date, setDate] = useState("2027-03-01");
  const [hour, setHour] = useState(9);
  const [pickedAddons, setPickedAddons] = useState<number[]>([]);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    void (async () => {
      const [d, p, a] = await Promise.all([
        fetch("/api/dealers").then((r) => r.json()),
        fetch("/api/packages").then((r) => r.json()),
        fetch("/api/addons").then((r) => r.json())
      ]);
      setDealers(Array.isArray(d) ? d : []);
      setPackages(Array.isArray(p) ? p : []);
      setAddons(Array.isArray(a) ? a : []);
    })();
  }, []);

  function toggleAddon(id: number) {
    setPickedAddons((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }

  async function submit() {
    setMsg("");
    // 客户不存在时先建档（已存在返回 200 原记录）
    await fetch("/api/customers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ phone, name, plate, member_level: "regular" })
    });
    const startAt = `${date}T${String(hour).padStart(2, "0")}:00:00.000Z`;
    const r = await fetch("/api/appointments", {
      method: "POST",
      headers: { "content-type": "application/json", "X-Dealer": dealerCode },
      body: JSON.stringify({ phone, package_id: packageId, start_at: startAt, addon_ids: pickedAddons })
    });
    const body = await r.json();
    if (!r.ok) {
      setMsg(`预约失败（${r.status} ${body.error ?? ""}）`);
      return;
    }
    setMsg(`预约成功 #${body.id}，应付 ¥${(body.payable_cents / 100).toFixed(2)}`);
  }

  return (
    <div className="card">
      <div className="grid">
        <div className="field">
          <label>门店</label>
          <select value={dealerCode} onChange={(e) => setDealerCode(e.target.value)}>
            {dealers.map((d) => (
              <option key={d.id} value={d.code}>
                {d.name}（{d.code}）
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>手机号</label>
          <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="13800000001" />
        </div>
        <div className="field">
          <label>姓名</label>
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label>车牌</label>
          <input value={plate} onChange={(e) => setPlate(e.target.value)} />
        </div>
        <div className="field">
          <label>套餐</label>
          <select value={packageId} onChange={(e) => setPackageId(Number(e.target.value))}>
            {packages.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}（{p.duration_hours}h）
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>日期（UTC）</label>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="field">
          <label>开始小时（UTC）</label>
          <select value={hour} onChange={(e) => setHour(Number(e.target.value))}>
            {Array.from({ length: 9 }, (_, i) => i + 9).map((h) => (
              <option key={h} value={h}>
                {String(h).padStart(2, "0")}:00
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field">
        <label>时段余量</label>
        <SlotGrid dealerCode={dealerCode} date={date} />
      </div>
      <div className="field">
        <label>加项</label>
        <div className="grid">
          {addons.map((a) => (
            <label key={a.id}>
              <input
                type="checkbox"
                checked={pickedAddons.includes(a.id)}
                onChange={() => toggleAddon(a.id)}
              />{" "}
              {a.name}（¥{(a.price_cents / 100).toFixed(2)}）
            </label>
          ))}
        </div>
      </div>
      <button type="button" data-testid="submit-booking" onClick={() => void submit()}>
        提交预约
      </button>
      {msg ? <p className="muted">{msg}</p> : null}
    </div>
  );
}
