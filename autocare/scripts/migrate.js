// 迁移执行器：按文件名顺序执行 migrations/*.sql，已执行过的跳过（schema_migrations 记账）。
const fs = require("node:fs");
const path = require("node:path");
const { Client } = require("pg");

const url = process.env.DATABASE_URL || "postgres://postgres:clawhunt123@127.0.0.1:5433/autocare";

(async () => {
  const c = new Client({ connectionString: url });
  await c.connect();
  await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  const dir = path.join(__dirname, "..", "migrations");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  const applied = new Set((await c.query("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
  for (const f of files) {
    if (applied.has(f)) continue;
    const sql = fs.readFileSync(path.join(dir, f), "utf8");
    await c.query("BEGIN");
    try {
      await c.query(sql);
      await c.query("INSERT INTO schema_migrations (name) VALUES ($1)", [f]);
      await c.query("COMMIT");
      console.log("[migrate] applied", f);
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    }
  }
  await c.end();
  console.log("[migrate] done");
})().catch((e) => {
  console.error("[migrate] failed:", e.message);
  process.exit(1);
});
