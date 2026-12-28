import { query } from "@/lib/db";

export const dynamic = "force-dynamic";

type DealerRow = { id: number; code: string; name: string; city: string; slot_capacity: number };
type PackageRow = { id: number; code: string; name: string; duration_hours: number; labor_rate_cents: number; base_parts_cents: number };

export default async function HomePage() {
  const dealers = await query<DealerRow>(
    "SELECT id, code, name, city, slot_capacity FROM dealers ORDER BY id"
  );
  const packages = await query<PackageRow>(
    "SELECT id, code, name, duration_hours, labor_rate_cents, base_parts_cents FROM service_packages ORDER BY id"
  );
  return (
    <section>
      <h1>门店</h1>
      <div className="grid">
        {dealers.map((d) => (
          <div className="card" key={d.id}>
            <strong>{d.name}</strong>
            <div className="muted">
              {d.city} · {d.code} · 每时段容量 {d.slot_capacity}
            </div>
          </div>
        ))}
      </div>
      <h1>保养套餐</h1>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>套餐</th>
              <th>时长</th>
              <th>工时费单价</th>
              <th>配件费</th>
            </tr>
          </thead>
          <tbody>
            {packages.map((p) => (
              <tr key={p.id}>
                <td>
                  {p.name} <span className="muted">{p.code}</span>
                </td>
                <td>{p.duration_hours} 小时</td>
                <td>¥{(p.labor_rate_cents / 100).toFixed(2)}/时</td>
                <td>¥{(p.base_parts_cents / 100).toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
