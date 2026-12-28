【单号 18834 · autocare 4S 店保养预约三轮回需求变更题包（Next.js 全栈 + 30 例 verifier）】delivering / 2026-12-28

一道完整的「Next.js 全栈 · 需求变更」题：轮次零的 autocare 预约后台能下单/查单/取消，
但容量按天按条数算、计价没有折扣与券、取消一律全退且不释放、没有改期/候补/信用分/对账。
考生按 `changes/` 三份变更单连续改造，`verifier/` 30 例程序化判分（容量并发 / 计价流水 /
候补信用对账 / 回归 / jsdom 时段格）。参考解、第二套机制不同的正确实现与三类规避样本齐全。

## 目录结构

```
TASK.md                         题面：背景、变更单、仓库、环境、30 例、接口契约、AC 映射、偏差
main 分支                       初始 workspace：轮次零预约流程 + 32 源文件（含 notify 桩）+ verifier
changes/                        三份需求变更单：CR-01 容量跨格 / CR-02 计价扣费 / CR-03 候补信用对账
autocare/                       Next 15 App Router + React 19 + TS + pg；migrations 001_core / 002_ops
  scripts/migrate.js            schema_migrations 记录已应用迁移（按文件名顺序）
  scripts/seed.mjs              确定性种子（SEED=20261227，mulberry32）
  lib/booking.ts                下单/详情/列表/取消/改期/爽约（参考解为事务版）
  lib/core.ts ledger.ts waitlist.ts reconcile.ts  参考解新增模块
  components/SlotGrid.tsx       时段格（main 为空壳，CR-01 落地）
verifier/                       8 文件 30 例：harness/global-setup/run.sh + round1/2/3 + regression + ui
solution/deploy.patch           main → solution-ref 参考解补丁（1465 行）
alt/fix.patch                   main → alt-ref 第二正确实现补丁（1597 行）
evidence/                       六分支判分账、全新克隆复验、规避补丁、种子与版本台账
```

## 分支模型与判分账（30 例）

| 分支 | 说明 | 实测 |
|---|---|---|
| `main` | 初始 workspace（轮次零） | 24 failed / 6 passed（绿：r1-1 r1-7 r2-1 g1 g2 g3） |
| `solution-ref` | 参考解：`slot_usage` 计数行 + `occupied < capacity` 条件更新；候补按 `seq` 取号；整数半分进位 | **30 passed**（39.36s） |
| `alt-ref` | 第二正确实现：锁 `dealers` 行 + 按 `appointments` 重叠行数现算容量；候补按 `created_at,id` 取号；`Math.round(x*pct/100)`；对账 JS 聚合 | **30 passed**（40.82s） |
| `evade-1` | 容量只在响应层由前端禁用把关，服务端无条件占用不判满 | 7 failed，红 `r1-1..r1-7` |
| `evade-2` | 取消只改状态记退款，不释放时段、不叫候补 | 6 failed，红 `r1-6 r2-10 r3-2 r3-3 r3-4 r3-8` |
| `evade-3` | 金额折成元用浮点算百分比 | 1 failed，恰红 `r2-4` |

六个分支的 `verifier/` 逐字节一致（`git diff main <branch> -- verifier` 为空）。
补丁均可 `git apply` 复现：`solution/deploy.patch`、`alt/fix.patch`（基于 `main`）；
`evidence/evasion/evade-{1,2,3}.patch`（基于 `solution-ref`）。

## 快速跑通（本机，PostgreSQL 须在 127.0.0.1:5433）

```bash
npm ci                         # 根 + autocare 工作区（约 152 包）
bash verifier/run.sh           # 自带重建库 autocare → 迁移 → 种子 → next build → 起服 8213 → 30 例
```

判分器全程串行（`fileParallelism: false`），单轮约 30–47s（含构建）；无需 `psql`，
建库/迁移/种子都由 `pg` 客户端与脚本完成；停服走 `taskkill /T /F`（Windows 宿主）。

## 验收标准 ↔ 证据

| 工单 AC | 落在哪里 |
|---|---|
| 1 题全：任务说明 / 初始 workspace / 参考解 / verifier | `TASK.md`；`changes/`；`main`；`solution-ref`+`alt-ref`；`solution/deploy.patch`、`alt/fix.patch`；`verifier/` 30 例 |
| 2 环境能独立启动并稳定复现 | `EVIDENCE.md` §2–§3；`evidence/clone/`（全新空目录 `npm ci` → 基线 24F/6P → 打补丁 → 30/30） |
| 3 verifier 独立设计、覆盖功能与回归 | `TASK.md` §6–§7；round1+ui 8 / round2 10 / round3 8 / regression 4；`trajectory.md` |
| 4 不完整实现与规避测试不通过；不同正确实现均通过 | `EVIDENCE.md` §1判分账；`evidence/runs/1..6` 原始输出；`evidence/evasion/*.patch` |
| 5 来源与授权说明 | `SOURCES.md` |

修订边界与偏差声明见 `TASK.md` §9；交付前自查见 `SELF-CHECK.md`。
