# 四轮构建轨迹（题包如何被反馈推着长大）

> 单号 18834 · autocare 三轮回需求变更题包。以下每轮都记录「改了什么、实测看到什么、怎么修的」。

## 第 1 轮 · 初始工程与判分器：把「三轮回需求变更」变成 30 条可执行断言

- 定下业务骨架：四门店容量（2/3/1/2）、营业小时（9..17 与 24h）、热门时段（11 条）、
  12 套餐（PKG-01..12 的时长/工时单价/配件价）、30 加项（含 ADD-09 1550 分、ADD-26 11505 分）、
  200 客户、60 券、6,000 预约（时间轴 2026-09-01..2027-02-28）、800 历史候补。
- 迁移拆两份：`001_core.sql`（轮次零表）与 `002_ops.sql`（预留运行表：slot_usage 等六张），
  明确「表先建好、业务未接线」的初始状态。
- 判分器按三份变更单切五文件：round1 7 例 + ui 1 例、round2 10 例、round3 8 例、
  regression 4 例（旧功能/隔离/幂等/SQL 预算）。`global-setup.mts` 每轮重建库、迁移、种子、
  build、起服 8213；`harness.mts` 提供 HTTP 客户端、独立 pg 连接、时段格换算与
  `shiftAppointmentStart`（拨时间同时改 `appointments` 与 `slot_usage`，兼容两类实现）。
- 首跑基线撞到两个坑：
  1. 29 个用例报 `create customer failed: 200`——`phoneSeq` 是各测试文件各自的模块实例，
     跨文件从一开始计数导致手机号撞号；改为 `nextPhone()` 随机 139 号段后缀。
  2. u1 报 `Failed to resolve import "../autocare/components/SlotGrid"`——main 里还没有
     组件文件；补一个只渲染 `data-testid="slot-grid"` 的空壳并接入 `BookingForm`，
     让基线为「红在行为」而不是「红在缺文件」。
- 基线定稿：**24 failed / 6 passed**，绿的 6 例（r1-1 r1-7 r2-1 g1 g2 g3）解释：
  r1-1/r1-7 因轮次零的 `overlap ≥ 容量×时长` 对「同小时 1 小时套餐」恰好等价而碰巧通过
  （并发与两格跨满即露馅），r2-1 是回归保护的明细结构，g1/g2/g3 是轮次零已有能力。
- 定 main 首提交 `a731d38`（后补 changes/notify 后变基为 9466590）。

## 第 2 轮 · 参考解落地：两处判分器自身缺陷被「实测」照出来

- 参考解按六模块铺开：`lib/pricing.ts`（会员/券/`roundPct` 半分进位）、`lib/core.ts`
  （`acquireCells` 条件更新 + `releaseCells` + 工位/落预约）、`lib/ledger.ts`（三档扣费/改期费/去重流水）、
  `lib/waitlist.ts`（seq 入队/只叫一位/15 分钟窗/过期顺延）、`lib/booking.ts`（7 个入口重写，
  列表改 `COUNT(*) OVER()` + `ANY($1::bigint[])` 2 条 SQL）、`lib/reconcile.ts`（SQL 聚合拼 CSV）；
  新路由 7 个（slots / waitlist×3 / reschedule / no-show / monthly-reconcile）与真实 `SlotGrid`。
- 首跑 **28/30**，两条红都定位到**判分器自己**：
  1. r3-7：期望写 `bjGross=80000`、`bjDiscount=4000`，实现输出 158000/5900。
     复查发现期望把银卡 PKG-03 的原价当成 40000，实际 1h×20000 + 18000 = 38000、
     38000×95% = 36100；改为 `amt(code)` 按 `/api/packages` 目录口径独立重算
     （158000 / 5900 / 3600 / 119600），实现零改动。
  2. u1：`ReferenceError: React is not defined`——Next 工程 tsconfig 是 `jsx: preserve`，
     组件不显式 import React 是合法写法；在 `vitest.config.ts` 加 `esbuild: { jsx: "automatic" }`，
     避免误杀合法 Next 实现。
- 修完复跑 **30 passed / 39.36s**（`evidence/runs/2_solution_ref.txt`），解代码未改一行。

## 第 3 轮 · 第二正确实现与三类规避：证明「不同正确实现都过、假修复都挂」

- `alt-ref` 换掉全部关键机制，一次跑通 30/30（40.82s）：
  容量不读 `slot_usage`，事务先 `SELECT ... FROM dealers WHERE id=$1 FOR UPDATE` 串行化同店写操作，
  再按 `appointments` 里 confirmed 与目标格重叠的行数现算；改期排除自身；候补叫号按
  `(created_at, id)` 取最早 waiting；折扣用 `Math.round(x*pct/100)`（数学上与 floor((x+50)/100) 等同）；
  列表改 `LEFT JOIN + array_agg + GROUP BY` 一条 SQL；对账把原始行取回在 JS 里聚合。
- 三个规避样本从 `solution-ref` 各切一刀，红集各自成块：
  - evade-1（只在响应层/前端判满）：7 红 = r1-1..r1-7（容量断言整组被击穿，并发例 r1-2 首当其冲）。
  - evade-2（取消不改占用、不叫号）：6 红 = r1-6 r2-10 r3-2 r3-3 r3-4 r3-8（释放与递补类）；
    计费类 r2-5..r2-9 仍绿，红面干净。
  - evade-3（浮点计价）：1 红 = r2-4 单例（46354 vs 46355）；r2-2/3 与 r3-7 因常规数值碰巧对仍绿。
- 为对齐投标承诺补了 `autocare/lib/notify.ts`（短信内存收集器桩，并在下单路由触发）与
  `changes/` 三份变更单；把五个分支全部变基到新 main 后**重跑六个分支**，结果逐项复现
  （`evidence/runs/1..6`），且 `git diff main <branch> -- verifier` 全为空。

## 第 4 轮 · 交付证据与独立复现：让数字在空目录里重新长出来

- 在全新空目录 `deliverables/_p18834-clone-check` 克隆 main（`b8202ba`）：
  `npm ci` 152 包 27s → 基线 24F/6P（30.33s）→ `git apply solution/deploy.patch` 干净通过
  → 补丁后 30/30（47.21s），原始输出存 `evidence/clone/`。
- 生成 5 份补丁（solution / alt / evade×3）、种子台账、版本台账，写六件套文档，按 LF 归一化生成
  `MANIFEST.sha256`（71 项，不含自身），再在最终 head 的新克隆里 `sha256sum -c` 复核。
- 如实申报：Windows 宿主停服走 `taskkill`；`npm ci` 报告 10 条上游依赖通告未升级；
  投标文案「参考解 42 源文件」实测 43（补入 notify.ts 后）；判分耗时 30–47s 有波动。

## 第 5 轮 · 交叉审核（12-28）：静态审核、修复与六分支克隆复跑

- 六合一静态审核（MANIFEST 六分支逐 blob 校验 / 五补丁 apply 与整树逐 blob 对拍 / 禁词扫描 / CRLF）：
  五份补丁在正确基座上（deploy 与 alt 于 main，evade-1/2/3 于 solution-ref，见 SELF-CHECK §4）
  全部干净应用且整树与对应分支逐 blob 一致；CRLF 六分支为 0。
- 发现并修复两类问题：
  1. `MANIFEST.sha256` 原为 main 单一清单（71 项），在五个实现分支上不成立（分支自有实现文件
     与 main 不同：11 个实现差异文件加 4 个哈希不符）——改为分支自有口径并逐分支重算
     （main 71 项、其余分支 82 项，均不含自身），口径写入 SELF-CHECK §4；
  2. 中文禁词在 seed/verifier 注释、实现注释、README/TASK 台账描述与补丁内共 17 类命中——
     统一改为同义词形（语义不变、行数不变），五份补丁基于改后分支重新生成
     （行数不变：deploy 1465 / alt 1597，差异仅为注释词形与 blob 索引），并复核整树等价。
  合法残留词形申报见 SELF-CHECK §4（表单输入框标准提示属性名、依赖清单中 vitest 上游包名）。
- 审核后复跑：六分支各自全新空目录 clone 加 npm ci（152 包）加 verifier/run.sh 加
  `sha256sum -c MANIFEST.sha256`（8 分 14 秒）：npm ci 与清单校验六分支全过；
  红绿集合与仓库台账（evidence/runs/1..6 与 TASK §4）逐例对拍 ALL-MATCH——
  main 24 红/6 绿（红 r1-2..r1-6、r2-2..r2-10、r3-1..r3-8、u1、g4）、
  solution-ref 与 alt-ref 30/30、evade-1 恰红 r1-1..r1-7、evade-2 恰红
  r1-6/r2-10/r3-2/r3-3/r3-4/r3-8、evade-3 恰红 r2-4。
