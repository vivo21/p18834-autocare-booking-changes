# 验收标准 ↔ 证据对照（18834）

所有数字来自本机实测原始输出：`evidence/runs/1..6`（六分支正式判分账）、
`evidence/clone/*`（全新空目录复验）、`evidence/seed.json`、`evidence/versions.txt`。
判分器每个分支都从 `DROP/CREATE DATABASE autocare` 起跑，自带迁移、种子、`next build`、
起服（8213）与停服，不复用上轮状态。

## 1. 判分账（原始输出索引）

> 口径注（审核轮）：下表为冻结头实测记录；审核轮词形修正后分支头前进，
> 最终树的红绿集合以审核轮全新克隆逐支复跑为准（与下表逐例对拍，见 trajectory 审核轮记录）。

| # | 分支 | 结果 | 红 / 绿 | 耗时 | 原始输出 |
|---|---|---|---|---|---|
| 1 | `main` | 24 failed / 6 passed | 绿：r1-1 r1-7 r2-1 g1 g2 g3 | 37.86s | `evidence/runs/1_baseline_main.txt` |
| 2 | `solution-ref` | **30 passed** | 全绿 | 39.36s | `evidence/runs/2_solution_ref.txt` |
| 3 | `alt-ref` | **30 passed** | 全绿 | 40.82s | `evidence/runs/3_alt_ref.txt` |
| 4 | `evade-1` | 7 failed / 23 passed | 红：r1-1 r1-2 r1-3 r1-4 r1-5 r1-6 r1-7 | 41.12s | `evidence/runs/4_evade_1.txt` |
| 5 | `evade-2` | 6 failed / 24 passed | 红：r1-6 r2-10 r3-2 r3-3 r3-4 r3-8 | 41.29s | `evidence/runs/5_evade_2.txt` |
| 6 | `evade-3` | 1 failed / 29 passed | 红：r2-4（单例） | 40.76s | `evidence/runs/6_evade_3.txt` |

三类规避与对应拦截点：

- **evade-1（容量只在响应层/前端判断）**：`acquireCells` 去掉了 `occupied < capacity`
  条件与 409 抛出，服务端无条件 `occupied+1`，只有 `SlotGrid` 的 `disabled` 在拦。
  → 直接打 API 时 8 并发全部 201（r1-2 红）、单格第 3 人 201（r1-1）、两格跨满格不拒（r1-3）、
  跨日 00:00 格满不拒（r1-4）、改期进满格不拒（r1-5）、取消后第 3 人仍可约（r1-6）、
  广州容量 1 第 2 人仍可约（r1-7）。7 例整组红，正好是 CR-01 的全部容量断言。
- **evade-2（取消只改状态、不释放、不递补）**：`cancelAppointment` 保留状态与分档退款，
  删掉 `releaseCells` 与逐格 `offerNextForCell`。→ 取消后余位不回升（r1-6 红）、
  重复取消后余位仍是 1 不是 2（r2-10 红）、取消后候补无人被叫号（r3-2 红）、
  过期顺延链断（r3-3 红）、并发取消后无 offered（r3-4 红）、确认后再取消无法顺延 seq2（r3-8 红）；
  纯计费类用例（r2-5..r2-9）仍绿——说明红的是释放/递补而非收款。
- **evade-3（浮点计价）**：`roundPct` 改成 `Math.round((amount/100)*(pct/100)*100)`。
  40000×95%/90%/85% 等常规值碰巧正确（r2-2 绿、r2-3 绿、r3-7 对账绿），只有
  51505×90% = 46354.5 被浮点吃成 46354（r2-4 红，期望 46355）。恰红 1 例，命中「半分进位」。

## 2. 全新克隆复验（独立空目录）

克隆源：`git clone --branch main <本仓库> deliverables/_p18834-clone-check`（clone 时 main 头
`b8202ba682e729d89a65129e5657fd77af639001`，即证据提交；`evidence/clone/clone_summary.txt` 记录）。

| 步骤 | 命令 | 结果 | 证据 |
|---|---|---|---|
| 装依赖 | `npm ci` | exit 0，`added 152 packages … in 27s` | `evidence/clone/npm_ci.txt` |
| 基线判分 | `bash verifier/run.sh` | 24 failed / 6 passed，30.33s | `evidence/clone/baseline_main.txt` |
| 打参考补丁 | `git apply --check solution/deploy.patch && git apply solution/deploy.patch` | 干净应用 | `evidence/clone/clone_summary.txt`（`patch_apply=ok`） |
| 补丁后判分 | `bash verifier/run.sh` | **30 passed**，47.21s | `evidence/clone/solution_patch.txt` |
| 清单校验 | 最终 head 的新克隆 `sha256sum -c MANIFEST.sha256` | 71/71 OK | `SELF-CHECK.md` §4 / `MANIFEST.sha256` |

## 3. 环境与数据台账

版本（`evidence/versions.txt`）：node v22.23.4、npm 10.9.9、next 15.5.31、react 19.0.0、
react-dom 19.0.0、pg 8.13.1、vitest 2.1.8、jsdom 25.0.1、typescript 5.7.2、
os win32 x64 10.0.26300、PostgreSQL 17.6（x86_64-windows）。

种子（`evidence/seed.json`，`node autocare/scripts/seed.mjs` 原始输出）：

```
{"seed":20261227,"dealers":4,"bays":24,"packages":12,"addons":30,"customers":200,
 "coupons":60,"appointments":6000,"appointment_addons":2717,"confirmed":1852,
 "slot_usage_rows":2387,"waitlist":800,"hot_slots":11}
```

种子时间轴 2026-09-01..2027-02-28：历史日以竣工为主、未来日以生效为主；判分用例的日期
（2027-03..05、2027-11 等）全部在种子窗口之外，因此每个用例自己造数、互不踩格；
`shiftAppointmentStart` 拨时间时同时改 `appointments` 与 `slot_usage`，两类实现口径一致。

## 4. 判分机制为什么这样设计（关键点）

- **每轮冷启动**：`global-setup.mts` 终止旧连接 → `DROP/CREATE DATABASE autocare` →
  `node autocare/scripts/migrate.js` → `node autocare/scripts/seed.mjs` → 清 `.verifier-sql.log`
  → `npm run build` → `npm start -- --port 8213`，测试全串行（`fileParallelism: false`），
  避免并发测试文件互相污染时段格。
- **主/次实现的公共面**：判分器只通过 HTTP + 契约表（`appointments` / `money_ledger` /
  `credit_ledger` / `waitlist_entries` / `coupons`）观察，不 import 业务模块；
  `slot_usage` 的占用值不被直接断言，只通过 `/api/slots` 的 `remaining` 间接验证——
  所以「计数行」与「按预约现算」两类实现都能过。
- **容量类用例的独立性**：r1-2 用 8 个并发 POST 压同一格（数据库唯一约束不是本题要求，
  必须靠事务/锁保证恰 1 成功）；r1-3 在两格套餐的第二格先占满后发起整单，断言第一格
  「占用不增」；r1-4 跨日格直接读两天各自的 `/api/slots`。
- **时间窗用例的可控性**：r2-6/r2-7 通过 `shiftAppointmentStart` 把预约拨到 `now+5h` 或
  `now+20min` 后的整点（`hourFloor` / `nextHourAfter`），不依赖 sleep 或假时钟；
  r3-3 用 SQL 把 `offered_at/expires_at` 整体前移 16 分钟再调 sweep。
- **并发幂等**：r1-2、r2-10、r3-4、g3 都是 `Promise.all` 真并发；判分器用独立 `pg` 连接
  回读流水条数、生效预约条数与 offered 数，不相信响应自报。
- **SQL 预算**：g4 在列表请求前清空 `.verifier-sql.log`，请求后数行数（1..4），
  基准实现 N+1 会打出 20+ 条；参考解 2 条（窗口计数 + ANY 批量加项）、第二实现 2–3 条
  （LEFT JOIN 聚合 + 空结果补 COUNT）。
- **UI 用例**：u1 在 jsdom 里 `vi.stubGlobal("fetch")` 直接渲染 `SlotGrid`，不依赖真实服务；
  `vitest.config.ts` 设 `esbuild.jsx = "automatic"`，使 Next 工程里按 `jsx: preserve`
  不显式 `import React` 的组件也能被渲染（合法 Next 写法不得被判红）。

## 5. 期望值不由实现自证

- **r3-7 的期望 CSV**：测试内按目录口径独立重算（`amt(code) = duration_hours×labor_rate_cents
  + base_parts_cents`，数据来自 `/api/packages`，与实现零共享代码）：
  北京四单 A/B/C/D 原价 40000 + 38000 + 40000 + 40000 = 158000，
  折扣 (0 + 1900 + 0 + 4000) = 5900，退款 36100，改期费 3600，net = 119600；深圳
  PKG-02 原价 88000、钻卡 85% 折后 74800；广州/上海全 0 行。逐字节比对 `r.text`。
  第一版期望曾把银卡 PKG-03 原价误写成 40000（得 80000/4000），实测输出 158000/5900 露出矛盾，
  复查目录价确认 38000 后改的是**测试期望**并重算（`main` 提交「verifier: 修正 r3-7 对账期望…」），
  实现未改——这正是期望独立于实现的证据。
- **金额类**：r2-2/3/4/6/7/8/9 的期望值由测试自带 `roundPct(amount,pct)=floor((amount×pct+50)/100)`
  独立计算（harness 与实现分文件、分语言层各自实现），不用实现导出的函数。
- **并发/落库类**：r1-2、r2-5、r2-10、r3-4 的条数断言全部走 `dbConn()` 独立 SQL 回读，
  而非解析响应计数。
- **UI**：u1 的 `/api/slots` 返回体是测试写死的固定 JSON（9 点 remaining 0 / 10 点 2 / 11 点 1），
  不调用真实接口，不存在「实现自证」。
- **季节/随机**：判分客户手机号 `139` + 随机 8 位（种子客户为 `138…`），并发造 8 个客户不撞号。

## 6. 已知事项与未验证项（如实记录）

- 宿主为 Windows：`stopServer` 走 `taskkill /PID x /T /F`；POSIX 信号分支未在本机实测
  （判分器在 Linux 下只需把停服命令换成 `kill` 即可，其余步骤与平台无关）。
- `npm ci` 输出 `10 vulnerabilities (4 moderate, 3 high, 3 critical)`：属锁定版本线
  （next 15.5.31 / vitest 2.1.8 工具链）的上游通告，为保持题包可复现未升级；判分离线运行不触达。
- 单轮判分耗时 30–47s（含 `next build`），随机器负载波动；六分支与克隆复验均无超时/重试。
- 投标文案写「参考解 42 源文件」：补入 `lib/notify.ts` 短信桩后实测 `main` 32 源文件、
  `solution-ref`/`alt-ref` 各 43 源文件（`git ls-files` 计数），文档以实测为准；
  `verifier/` 8 文件 30 例、`changes/` 3 份变更单与文案一致。
- 未做真实浏览器 E2E（无 Playwright 依赖）；UI 只覆盖 jsdom 渲染，其余为 HTTP/DB 断言。
