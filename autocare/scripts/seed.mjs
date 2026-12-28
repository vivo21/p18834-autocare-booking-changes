// autocare 合成数据：4 门店 / 24 工位 / 12 套餐 / 30 加项 / 200 客户 / 6,000 预约 /
// 800 条历史候补 / 60 张优惠券 / 3 个月以上对账样本。门店名、车牌、手机号全合成。
// SEED 固定 20261227；重跑结果逐字节一致。
import pg from "pg";
import { mkRandom } from "./seedgen.mjs";

const SEED = 20261227;
const DB_URL = process.env.DATABASE_URL || "postgres://postgres:clawhunt123@127.0.0.1:5433/autocare";
// 种子生成基准时刻：此日之前视为历史（竣工/取消/爽约），之后视为未来（大多仍生效）。
const BASE_DATE = "2026-12-28";

const DEALERS = [
  { code: "AC-BJ01", name: "京驰 4S 旗舰店", city: "北京", cap: 2 },
  { code: "AC-SH02", name: "沪江汽车服务中心", city: "上海", cap: 3 },
  { code: "AC-GZ03", name: "穗丰 24h 快保站", city: "广州", cap: 1 },
  { code: "AC-SZ04", name: "鹏城养车工场", city: "深圳", cap: 2 }
];

const PACKAGES = [
  ["PKG-01", "小保养（机油机滤）", 1, 18000, 22000],
  ["PKG-02", "大保养（全车油液）", 2, 18000, 52000],
  ["PKG-03", "刹车系统养护", 1, 20000, 18000],
  ["PKG-04", "空调系统清洗", 1, 16000, 9000],
  ["PKG-05", "四轮定位", 2, 15000, 12000],
  ["PKG-06", "变速箱油更换", 2, 22000, 48000],
  ["PKG-07", "发动机深度养护", 3, 20000, 39000],
  ["PKG-08", "电瓶检测更换", 1, 12000, 36000],
  ["PKG-09", "全车精细打蜡", 2, 14000, 8000],
  ["PKG-10", "火花塞更换", 1, 18000, 26000],
  ["PKG-11", "冷却系统清洗", 2, 16000, 15000],
  ["PKG-12", "年检前深度检测", 3, 15000, 6000]
];

const ADDONS = [
  ["机油升级（全合成）", "part", 8800],
  ["机油滤清器", "part", 4500],
  ["空气滤清器", "part", 5800],
  ["空调滤清器", "part", 6200],
  ["燃油滤清器", "part", 9500],
  ["雨刮片（对）", "part", 5900],
  ["前刹车片", "part", 26800],
  ["后刹车片", "part", 23800],
  ["玻璃水（-25℃）", "part", 1550],
  ["燃油宝（套装）", "part", 6800],
  ["节气门清洗", "labor", 6800],
  ["喷油嘴清洗", "labor", 12800],
  ["轮胎动平衡（四轮）", "labor", 8000],
  ["四轮换位", "labor", 4000],
  ["全车内饰除菌", "labor", 9800],
  ["空调管路加氟", "labor", 15000],
  ["前大灯翻新（对）", "part", 16800],
  ["蓄电池（启停型）", "part", 52000],
  ["火花塞（四支）", "part", 29600],
  ["正时皮带套件", "part", 46500],
  ["防冻液更换", "part", 8800],
  ["转向助力油", "part", 7400],
  ["差速器油", "part", 12600],
  ["天窗导轨润滑", "labor", 3600],
  ["门铰链润滑", "labor", 2200],
  ["空调滤芯（活性炭）", "part", 11505],
  ["发动机护板紧固", "labor", 3200],
  ["底盘装甲喷涂", "part", 19800],
  ["真皮座椅护理", "part", 12800],
  ["车载香薰替换装", "part", 3900]
];

const HOT_HOURS = {
  1: [10, 11, 15],
  2: [9, 10, 14, 15],
  3: [10, 15],
  4: [11, 14]
};

const MEMBER_PCT = { regular: 100, silver: 95, gold: 90, platinum: 85 };
const PROVINCES = ["京", "沪", "粤", "川", "渝", "浙"];
const PLATE_CHARS = "0123456789ABCDEFGHJKLMNPQRSTUVWXYZ";

function pad(n, w = 2) {
  return String(n).padStart(w, "0");
}
function roundPct(amount, pct) {
  return Math.floor((amount * pct + 50) / 100);
}
function allowedHours(dealerIdx) {
  // dealer 3（穗丰 24h 快保站）全天 24 格；其余门店 09:00–18:00（起始小时 9..17）。
  if (dealerIdx === 2) return Array.from({ length: 24 }, (_, i) => i);
  return Array.from({ length: 9 }, (_, i) => i + 9);
}

function buildQuote(pkg, addons) {
  const items = [];
  const labor = pkg.duration_hours * pkg.labor_rate_cents;
  items.push({
    kind: "labor",
    code: "LABOR",
    label: `工时费（${pkg.duration_hours} 小时）`,
    qty: pkg.duration_hours,
    unit_cents: pkg.labor_rate_cents,
    subtotal_cents: labor
  });
  items.push({
    kind: "part",
    code: "PKG-PARTS",
    label: "套餐配件",
    qty: 1,
    unit_cents: pkg.base_parts_cents,
    subtotal_cents: pkg.base_parts_cents
  });
  for (const a of addons) {
    items.push({
      kind: "addon",
      code: a.code,
      label: a.name,
      qty: 1,
      unit_cents: a.price_cents,
      subtotal_cents: a.price_cents
    });
  }
  const subtotal = items.reduce((s, it) => s + it.subtotal_cents, 0);
  return { items, subtotal_cents: subtotal };
}

async function main() {
  const c = new pg.Client({ connectionString: DB_URL });
  await c.connect();
  const rnd = mkRandom(SEED);

  await c.query(`TRUNCATE appointment_addons, money_ledger, credit_ledger, waitlist_entries,
    coupons, appointments, customers, service_packages, addons, bays, dealers,
    slot_usage, hot_slots, dealer_slot_hours RESTART IDENTITY CASCADE`);

  // 门店
  for (const d of DEALERS) {
    await c.query("INSERT INTO dealers (code, name, city, slot_capacity) VALUES ($1,$2,$3,$4)", [
      d.code, d.name, d.city, d.cap
    ]);
  }
  // 每店 6 个工位：共 24
  for (let di = 0; di < DEALERS.length; di++) {
    for (let k = 1; k <= 6; k++) {
      await c.query("INSERT INTO bays (dealer_id, code) VALUES ($1,$2)", [di + 1, `B${k}`]);
    }
  }
  // 门店营业小时
  for (let di = 0; di < DEALERS.length; di++) {
    for (const h of allowedHours(di)) {
      await c.query("INSERT INTO dealer_slot_hours (dealer_id, slot_hour) VALUES ($1,$2)", [di + 1, h]);
    }
  }
  // 热门时段
  for (const [d, hours] of Object.entries(HOT_HOURS)) {
    for (const h of hours) {
      await c.query("INSERT INTO hot_slots (dealer_id, slot_hour) VALUES ($1,$2)", [Number(d), h]);
    }
  }
  // 套餐
  for (const [code, name, dur, labor, parts] of PACKAGES) {
    await c.query(
      "INSERT INTO service_packages (code, name, duration_hours, labor_rate_cents, base_parts_cents) VALUES ($1,$2,$3,$4,$5)",
      [code, name, dur, labor, parts]
    );
  }
  // 加项
  for (let i = 0; i < ADDONS.length; i++) {
    const [name, kind, price] = ADDONS[i];
    await c.query("INSERT INTO addons (code, name, kind, price_cents) VALUES ($1,$2,$3,$4)", [
      `ADD-${pad(i + 1)}`, name, kind, price
    ]);
  }
  // 客户 200
  const customers = [];
  for (let i = 0; i < 200; i++) {
    const r = rnd.next();
    const level = r < 0.55 ? "regular" : r < 0.75 ? "silver" : r < 0.9 ? "gold" : "platinum";
    const prov = PROVINCES[rnd.int(PROVINCES.length)];
    const letter = "ABCDEFGH"[rnd.int(8)];
    let tail = "";
    for (let k = 0; k < 5; k++) tail += PLATE_CHARS[rnd.int(PLATE_CHARS.length)];
    const phone = `1380000${pad(i + 1, 4)}`;
    const name = `车主${pad(i + 1, 4)}`;
    const plate = `${prov}${letter}${tail}`;
    customers.push({ phone, name, plate, level });
    await c.query(
      "INSERT INTO customers (phone, name, plate, member_level, credit_score) VALUES ($1,$2,$3,$4,100)",
      [phone, name, plate, level]
    );
  }
  // 优惠券 60（未使用）：前 60 位客户各 1 张
  for (let i = 0; i < 60; i++) {
    const code = `WELCOME${pad(i + 1, 3)}`;
    if (i % 2 === 0) {
      const value = [10, 15, 20, 30][i % 4];
      const cap = [2000, 3000, 5000][i % 3];
      await c.query(
        "INSERT INTO coupons (code, kind, value, max_discount_cents, customer_id) VALUES ($1,'percent',$2,$3,$4)",
        [code, value, cap, i + 1]
      );
    } else {
      const value = [5000, 8000, 10000][i % 3];
      await c.query(
        "INSERT INTO coupons (code, kind, value, max_discount_cents, customer_id) VALUES ($1,'amount',$2,NULL,$3)",
        [code, value, i + 1]
      );
    }
  }

  // 时间轴：2026-09-01 .. 2027-02-28
  const days = [];
  for (let t = Date.UTC(2026, 8, 1); t <= Date.UTC(2027, 1, 28); t += 86400000) {
    days.push(new Date(t).toISOString().slice(0, 10));
  }
  const occ = new Map();
  const occKey = (d, date, h) => `${d}|${date}|${h}`;
  const capOf = (di) => DEALERS[di].cap;
  const canPlace = (di, date, hour, dur) => {
    const allowed = new Set(allowedHours(di));
    for (let i = 0; i < dur; i++) {
      const h = hour + i;
      if (h > 23 || !allowed.has(h)) return false;
      if ((occ.get(occKey(di, date, h)) || 0) >= capOf(di)) return false;
    }
    return true;
  };

  const appts = [];
  outer: for (let pass = 0; pass < 10; pass++) {
    const pTry = pass === 0 ? 0.55 : 0.4;
    for (const date of days) {
      const isPast = date < BASE_DATE;
      for (let di = 0; di < DEALERS.length; di++) {
        for (const hour of allowedHours(di)) {
          if (appts.length >= 6000) break outer;
          if (rnd.next() > pTry) continue;
          const pkgIdx = rnd.int(PACKAGES.length);
          const pkgRow = PACKAGES[pkgIdx];
          const dur = pkgRow[2];
          if (!canPlace(di, date, hour, dur)) continue;
          const custIdx = rnd.int(200);
          const cust = customers[custIdx];
          // 状态：历史日以竣工为主；未来日以生效为主
          const rs = rnd.next();
          let status;
          if (isPast) status = rs < 0.8 ? "completed" : rs < 0.92 ? "cancelled" : "no_show";
          else status = rs < 0.92 ? "confirmed" : "cancelled";
          // 加项 0–2 个
          const addonCount = rnd.next() < 0.45 ? rnd.int(3) : 0;
          const picked = new Set();
          while (picked.size < addonCount) picked.add(rnd.int(ADDONS.length));
          const addonList = [...picked].sort((a, b) => a - b).map((ai) => ({
            id: ai + 1,
            code: `ADD-${pad(ai + 1)}`,
            name: ADDONS[ai][0],
            price_cents: ADDONS[ai][2]
          }));
          const pkg = {
            code: pkgRow[0],
            name: pkgRow[1],
            duration_hours: dur,
            labor_rate_cents: pkgRow[3],
            base_parts_cents: pkgRow[4]
          };
          const q = buildQuote(pkg, addonList);
          const payable = roundPct(q.subtotal_cents, MEMBER_PCT[cust.level]);
          const startIso = `${date}T${pad(hour)}:00:00.000Z`;
          const endIso = new Date(Date.parse(startIso) + dur * 3600000).toISOString();
          const bayId = di * 6 + ((appts.length % 6) + 1);
          appts.push({
            dealer_id: di + 1,
            customer_id: custIdx + 1,
            package_id: pkgIdx + 1,
            bay_id: bayId,
            plate: cust.plate,
            start_at: startIso,
            end_at: endIso,
            status,
            amount_cents: q.subtotal_cents,
            payable_cents: payable,
            breakdown: {
              items: q.items,
              subtotal_cents: q.subtotal_cents,
              member_discount_cents: q.subtotal_cents - payable,
              coupon_discount_cents: 0,
              payable_cents: payable
            },
            addons: addonList
          });
          // 生成期占位：全部计入（未来日取消是后来发生的，生成时仍占过位）
          for (let i = 0; i < dur; i++) {
            const k = occKey(di, date, hour + i);
            occ.set(k, (occ.get(k) || 0) + 1);
          }
        }
      }
    }
  }
  if (appts.length !== 6000) throw new Error(`appointments generated ${appts.length} != 6000`);

  // 批量写 appointments（500 条/批），自增 id 从 1 起顺序分配
  const COLS = 13;
  for (let off = 0; off < appts.length; off += 500) {
    const chunk = appts.slice(off, off + 500);
    const values = [];
    const params = [];
    let p = 1;
    for (const a of chunk) {
      values.push(
        `($${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++})`
      );
      params.push(
        a.dealer_id, a.customer_id, a.package_id, a.bay_id, a.plate, a.start_at, a.end_at,
        a.status, a.amount_cents, a.payable_cents, 0, 0, JSON.stringify(a.breakdown)
      );
    }
    await c.query(
      `INSERT INTO appointments (dealer_id, customer_id, package_id, bay_id, plate, start_at, end_at,
        status, amount_cents, payable_cents, refunded_cents, reschedule_count, breakdown)
       VALUES ${values.join(",")}`,
      params
    );
    if (p - 1 !== chunk.length * COLS) throw new Error("param count mismatch");
  }

  // appointment_addons：按预约 id 顺序
  const addonRows = [];
  for (let i = 0; i < appts.length; i++) {
    for (const a of appts[i].addons) addonRows.push([i + 1, a.id, a.price_cents]);
  }
  for (let off = 0; off < addonRows.length; off += 800) {
    const chunk = addonRows.slice(off, off + 800);
    const values = chunk.map((_, i) => `($${i * 3 + 1},$${i * 3 + 2},$${i * 3 + 3})`).join(",");
    await c.query(
      `INSERT INTO appointment_addons (appointment_id, addon_id, price_cents) VALUES ${values}`,
      chunk.flat()
    );
  }

  // slot_usage：仅对「仍生效（confirmed）」的预约记占位；容量 = 门店每时段容量
  const usage = new Map();
  for (const a of appts) {
    if (a.status !== "confirmed") continue;
    const dur = Math.round((Date.parse(a.end_at) - Date.parse(a.start_at)) / 3600000);
    const date = a.start_at.slice(0, 10);
    const hour = Number(a.start_at.slice(11, 13));
    for (let i = 0; i < dur; i++) {
      const k = `${a.dealer_id}|${date}|${hour + i}`;
      usage.set(k, (usage.get(k) || 0) + 1);
    }
  }
  let usageRows = 0;
  for (const [k, n] of usage) {
    const [d, date, h] = k.split("|");
    await c.query(
      "INSERT INTO slot_usage (dealer_id, slot_date, slot_hour, capacity, occupied) VALUES ($1,$2,$3,$4,$5)",
      [Number(d), date, Number(h), capOf(Number(d) - 1), n]
    );
    usageRows++;
  }

  // 候补历史 800 条（均已过期，为轮次三的候补队列提供历史上下文）
  const wlSeq = new Map();
  const pastDays = days.filter((d) => d < BASE_DATE);
  for (let i = 0; i < 800; i++) {
    const di = rnd.int(4);
    const date = pastDays[rnd.int(pastDays.length)];
    const hour = 9 + rnd.int(9);
    const startIso = `${date}T${pad(hour)}:00:00.000Z`;
    const startMs = Date.parse(startIso);
    const custIdx = rnd.int(200);
    const pkgIdx = rnd.int(12);
    const key = `${di + 1}|${startIso}`;
    const seq = (wlSeq.get(key) || 0) + 1;
    wlSeq.set(key, seq);
    const offered = new Date(startMs - (10 + rnd.int(280)) * 60000);
    const expires = new Date(offered.getTime() + 15 * 60000);
    await c.query(
      `INSERT INTO waitlist_entries (dealer_id, start_at, customer_id, package_id, seq, status, offered_at, expires_at, created_at)
       VALUES ($1,$2,$3,$4,$5,'expired',$6,$7,$8)`,
      [di + 1, startIso, custIdx + 1, pkgIdx + 1, seq, offered.toISOString(), expires.toISOString(),
        new Date(offered.getTime() - 3600000).toISOString()]
    );
  }

  const summary = {
    seed: SEED,
    dealers: DEALERS.length,
    bays: 24,
    packages: PACKAGES.length,
    addons: ADDONS.length,
    customers: 200,
    coupons: 60,
    appointments: appts.length,
    appointment_addons: addonRows.length,
    confirmed: appts.filter((a) => a.status === "confirmed").length,
    slot_usage_rows: usageRows,
    waitlist: 800,
    hot_slots: Object.values(HOT_HOURS).reduce((s, a) => s + a.length, 0)
  };
  console.log(JSON.stringify(summary));
  await c.end();
}

main().catch((e) => {
  console.error("[seed] failed:", e);
  process.exit(1);
});
