// 判分共享工具：起服/停服、HTTP 客户端、数据库直读、时段格换算。
// 判分账里的所有数字都在测试里当场产生；harness 只负责环境与原语。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

export const ROOT = process.cwd();
export const PORT = Number(process.env.VERIFIER_PORT || 8213);
export const BASE = `http://127.0.0.1:${PORT}`;
export const DB = "autocare";
export const DB_URL = "postgres://postgres:clawhunt123@127.0.0.1:5433/autocare";
export const SQL_LOG = path.join(ROOT, ".verifier-sql.log");

export const HOUR_MS = 3600000;

// 种子锚点（与 autocare/scripts/seed.mjs 对齐）：
//   AC-BJ01 北京 · 容量 2 · 营业 9..17 · 热门 10/11/15
//   AC-SH02 上海 · 容量 3 · 营业 9..17 · 热门 9/10/14/15
//   AC-GZ03 广州 · 容量 1 · 24 小时 · 热门 10/15
//   AC-SZ04 深圳 · 容量 2 · 营业 9..17 · 热门 11/14
export const D1 = "AC-BJ01";
export const D2 = "AC-SH02";
export const D3 = "AC-GZ03";
export const D4 = "AC-SZ04";

// 剥掉外部工具注入的环境变量，避免干扰 next build / 子进程。
export function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.CODEBUDDY_SAFE_DELETE_BULK_STATE_DIR;
  delete env.CODEBUDDY_TOOL_CALL_ID;
  return { ...env, DATABASE_URL: DB_URL, ...extra };
}

export function adminConn(): pg.Client {
  return new pg.Client({
    host: "127.0.0.1", port: 5433, user: "postgres",
    password: "clawhunt123", database: "postgres", application_name: "verifier-admin"
  });
}

export function dbConn(): pg.Client {
  return new pg.Client({
    host: "127.0.0.1", port: 5433, user: "postgres",
    password: "clawhunt123", database: DB, application_name: "verifier-admin"
  });
}

export function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host: "127.0.0.1", port });
    s.setTimeout(700);
    s.on("connect", () => { s.destroy(); resolve(true); });
    s.on("error", () => resolve(false));
    s.on("timeout", () => { s.destroy(); resolve(false); });
  });
}

export async function waitPort(port: number, up: boolean, timeoutMs: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if ((await portOpen(port)) === up) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return (await portOpen(port)) === up;
}

export interface HttpResp {
  status: number;
  body: any;
  text: string;
  headers: Record<string, string>;
}

export async function http(
  method: string,
  p: string,
  opts: { dealer?: string; body?: unknown; idem?: string; headers?: Record<string, string> } = {}
): Promise<HttpResp> {
  const headers: Record<string, string> = { "content-type": "application/json", ...(opts.headers || {}) };
  if (opts.dealer) headers["x-dealer"] = opts.dealer;
  if (opts.idem) headers["idempotency-key"] = opts.idem;
  const r = await fetch(`${BASE}${p}`, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
  });
  const text = await r.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { /* 非 JSON 响应（如 CSV）按原文断言 */ }
  const hdrs: Record<string, string> = {};
  r.headers.forEach((v, k) => { hdrs[k] = v; });
  return { status: r.status, body, text, headers: hdrs };
}

export const get = (p: string, opts: { dealer?: string } = {}) => http("GET", p, opts);
export const post = (p: string, body: unknown, opts: { dealer?: string; idem?: string } = {}) =>
  http("POST", p, { ...opts, body });
export const patch = (p: string, body: unknown, opts: { dealer?: string } = {}) =>
  http("PATCH", p, { ...opts, body });

export async function startServer(port: number): Promise<ChildProcess> {
  if (await portOpen(port)) throw new Error(`端口 ${port} 已被占用：请先清理孤儿服务进程`);
  const child = spawn("npm", ["start", "--", "--port", String(port)], {
    cwd: ROOT,
    shell: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: cleanEnv({ AUTOCARE_SQL_LOG: SQL_LOG })
  });
  return child;
}

export async function stopServer(child: ChildProcess, port: number): Promise<void> {
  if (typeof child.pid === "number") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  }
  await waitPort(port, false, 8000);
}

// ---------- 业务侧原语（测试共用） ----------

// 每个测试文件有独立的模块实例，手机号用随机 8 位后缀避免跨文件撞号
// （建库后种子占用 13800000001..13800000200，判分号段 139 开头不冲突）。
export function nextPhone(): string {
  return `139${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
}

export function roundPct(amount: number, pct: number): number {
  // 半分进位（四舍五入到分）的整数实现
  return Math.floor((amount * pct + 50) / 100);
}

export function slotIso(date: string, hour: number): string {
  return `${date}T${String(hour).padStart(2, "0")}:00:00.000Z`;
}

export function cellsOf(start: Date, hours: number): { date: string; hour: number }[] {
  const out: { date: string; hour: number }[] = [];
  for (let i = 0; i < hours; i++) {
    const t = new Date(start.getTime() + i * HOUR_MS);
    out.push({ date: t.toISOString().slice(0, 10), hour: t.getUTCHours() });
  }
  return out;
}

// 整点到分钟边界：hourFloor(now + n 小时) 落在 [n-1h+? ] 的窗口里由调用方保证。
export function hourFloor(ms: number): string {
  return new Date(Math.floor(ms / HOUR_MS) * HOUR_MS).toISOString();
}
export function nextHourAfter(ms: number): string {
  return new Date(Math.ceil(ms / HOUR_MS) * HOUR_MS).toISOString();
}

export interface Customer {
  id: number;
  phone: string;
  name: string;
  plate: string;
  member_level: string;
  credit_score: number;
}

export async function makeCustomer(level: string = "regular"): Promise<Customer> {
  const phone = nextPhone();
  const r = await post("/api/customers", {
    phone,
    name: `判分客户${phone.slice(-4)}`,
    plate: `京A${phone.slice(-5)}`,
    member_level: level
  });
  if (r.status !== 201) throw new Error(`create customer failed: ${r.status} ${r.text}`);
  return r.body as Customer;
}

export async function book(
  dealer: string,
  phone: string,
  packageId: number,
  startAt: string,
  opts: { addonIds?: number[]; couponCode?: string; idem?: string } = {}
) {
  return post(
    "/api/appointments",
    {
      phone,
      package_id: packageId,
      start_at: startAt,
      addon_ids: opts.addonIds ?? [],
      ...(opts.couponCode ? { coupon_code: opts.couponCode } : {})
    },
    { dealer, idem: opts.idem }
  );
}

export async function getSlots(dealer: string, date: string) {
  return get(`/api/slots?date=${date}`, { dealer });
}

export function remainingOf(slotsBody: any, hour: number): number | undefined {
  const arr = slotsBody?.slots;
  if (!Array.isArray(arr)) return undefined;
  const hit = arr.find((s: { hour: number }) => Number(s.hour) === hour);
  return hit ? Number(hit.remaining) : undefined;
}

export async function addCoupon(
  code: string,
  kind: "percent" | "amount",
  value: number,
  cap: number | null,
  customerId: number
): Promise<void> {
  const c = dbConn();
  await c.connect();
  try {
    await c.query(
      "INSERT INTO coupons (code, kind, value, max_discount_cents, customer_id) VALUES ($1,$2,$3,$4,$5)",
      [code, kind, value, cap, customerId]
    );
  } finally {
    await c.end();
  }
}

// 把预约改到新的起始时刻（用于构造「距开始 X 小时」的时间窗场景）：
// 同步调整 slot_usage 的占用计数，保证按计数行实现的方案与按预约现算的方案看到的一致。
export async function shiftAppointmentStart(
  appt: { id: number; dealer_id: number; start_at: string; end_at: string },
  newStartIso: string
): Promise<void> {
  const durMs = Date.parse(appt.end_at) - Date.parse(appt.start_at);
  const durHours = Math.round(durMs / HOUR_MS);
  const oldCells = cellsOf(new Date(appt.start_at), durHours);
  const newCells = cellsOf(new Date(newStartIso), durHours);
  const c = dbConn();
  await c.connect();
  try {
    for (const cell of oldCells) {
      await c.query(
        "UPDATE slot_usage SET occupied = GREATEST(occupied - 1, 0) WHERE dealer_id=$1 AND slot_date=$2 AND slot_hour=$3",
        [appt.dealer_id, cell.date, cell.hour]
      );
    }
    for (const cell of newCells) {
      await c.query(
        `INSERT INTO slot_usage (dealer_id, slot_date, slot_hour, capacity, occupied)
         SELECT d.id, $2, $3, d.slot_capacity, 1 FROM dealers d WHERE d.id = $1
         ON CONFLICT (dealer_id, slot_date, slot_hour)
         DO UPDATE SET occupied = slot_usage.occupied + 1`,
        [appt.dealer_id, cell.date, cell.hour]
      );
    }
    await c.query(
      "UPDATE appointments SET start_at=$1, end_at=$2 WHERE id=$3",
      [newStartIso, new Date(Date.parse(newStartIso) + durMs).toISOString(), appt.id]
    );
  } finally {
    await c.end();
  }
}

export async function sqlQuery<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
  const c = dbConn();
  await c.connect();
  try {
    const r = await c.query(text, params as any[]);
    return r.rows as T[];
  } finally {
    await c.end();
  }
}

export async function ensureSqlLogEmpty(): Promise<void> {
  if (!fs.existsSync(SQL_LOG)) throw new Error(`SQL 日志文件不存在：${SQL_LOG}`);
  fs.writeFileSync(SQL_LOG, "");
}
export function sqlLogLines(): string[] {
  if (!fs.existsSync(SQL_LOG)) return [];
  return fs
    .readFileSync(SQL_LOG, "utf8")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}
