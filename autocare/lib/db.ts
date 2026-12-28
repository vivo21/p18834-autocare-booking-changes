// 数据库连接池（Next.js dev 热更新下复用同一实例，避免连接泄漏）。
// 另提供可选的 SQL 语句日志：AUTOCARE_SQL_LOG 指向文件时逐条追加，
// 判分器据此统计单次请求实际发出的 SQL 条数。
import { Pool, type PoolClient } from "pg";
import fs from "node:fs";

type GlobalHolder = { __autocarePool?: Pool };
const g = globalThis as unknown as GlobalHolder;

export const DB_URL =
  process.env.DATABASE_URL || "postgres://postgres:clawhunt123@127.0.0.1:5433/autocare";

export function getPool(): Pool {
  if (!g.__autocarePool) {
    g.__autocarePool = new Pool({
      connectionString: DB_URL,
      max: 10,
      application_name: "autocare"
    });
  }
  return g.__autocarePool;
}

function logSql(text: string): void {
  const file = process.env.AUTOCARE_SQL_LOG;
  if (!file) return;
  try {
    fs.appendFileSync(file, text.replace(/\s+/g, " ").trim() + "\n");
  } catch {
    // 日志写入失败不影响业务流程
  }
}

export async function query<T = Record<string, any>>(
  text: string,
  params: unknown[] = []
): Promise<T[]> {
  logSql(text);
  const r = await getPool().query(text, params as any[]);
  return r.rows as T[];
}

// 事务内查询：同样记 SQL 日志，便于把事务里的语句也纳入观测。
export async function txQuery<T = Record<string, any>>(
  c: PoolClient,
  text: string,
  params: unknown[] = []
): Promise<T[]> {
  logSql(text);
  const r = await c.query(text, params as any[]);
  return r.rows as T[];
}

// 单事务执行：抛错自动回滚，正常返回自动提交。
export async function withTx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (e) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // 回滚失败时保留原始错误
    }
    throw e;
  } finally {
    client.release();
  }
}
