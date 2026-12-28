// 判分编排：重建库 → 迁移 → 灌合成数据 → 构建 → 起服务 → 提供就绪标记。
// 判分账自含环境准备：全新 clone 只需 PG 在 5433，run.sh 就能跑。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { DB, PORT, SQL_LOG, adminConn, cleanEnv, startServer, stopServer, waitPort } from "./harness.mts";

function sh(cmd: string, args: string[], env: NodeJS.ProcessEnv): void {
  const r = spawnSync(cmd, args, {
    cwd: process.cwd(),
    shell: true,
    encoding: "utf8",
    timeout: 300000,
    env
  });
  if ((r.status ?? -1) !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} 失败：\n${r.stdout}\n${r.stderr}`);
  }
}

export default async function setup({ provide }: { provide: (key: string, value: unknown) => void }) {
  const admin = adminConn();
  await admin.connect();
  await admin.query(
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
    [DB]
  );
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
  await admin.query(`CREATE DATABASE ${DB}`);
  await admin.end();

  const env = cleanEnv();
  sh("node", ["autocare/scripts/migrate.js"], env);
  sh("node", ["autocare/scripts/seed.mjs"], env);
  fs.writeFileSync(SQL_LOG, "");
  sh("npm", ["run", "build"], env);

  const child = await startServer(PORT);
  if (!(await waitPort(PORT, true, 60000))) {
    throw new Error("被测服务未在 60s 内监听端口（npm start -- --port 失效或构建失败）");
  }

  provide("ready", { port: PORT, node: process.version });

  return async () => {
    await stopServer(child, PORT);
  };
}
