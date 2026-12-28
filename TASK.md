# autocare 4S 店保养预约系统：三轮回需求变更题（Next.js 全栈 · 困难）

> 单号 18834 · 业务、门店名、车牌与手机号均为题包内自创/合成数据（SEED=20261227）。
> 判分器 30 例全部为程序化断言，无人工判定。

## 1. 题目背景

`autocare` 是四家门店共用的保养预约后台：

| 门店 code | 名称 | 每格容量 | 营业小时（UTC） | 热门时段（UTC 小时） |
| --- | --- | --- | --- | --- |
| AC-BJ01 | 京驰 4S 旗舰店 | 2 | 9–17 可起始 | 10 / 11 / 15 |
| AC-SH02 | 沪江汽车服务中心 | 3 | 9–17 可起始 | 9 / 10 / 14 / 15 |
| AC-GZ03 | 穗丰 24h 快保站 | 1 | 0–23 全天 | 10 / 15 |
| AC-SZ04 | 鹏城养车工场 | 2 | 9–17 可起始 | 11 / 14 |

`main` 分支是「轮次零」上线版：客户建档、目录（12 套餐 / 30 加项 / 4 门店）、
下单（工时费 + 套餐配件 + 加项逐项明细）、预约详情、列表（分页/日期/车牌/状态筛选）、
取消（一律全额退）以及门店级 `X-Dealer` 隔离都已可用。

但业务侧随即提出三份需求变更单（见 `changes/`），而 `migrations/002_ops.sql`
里为这些变更预留的运行表（`dealer_slot_hours` / `slot_usage` / `hot_slots` /
`waitlist_entries` / `money_ledger` / `credit_ledger`）尚未接入任何代码。

**考生的任务**：在不破坏轮次零已有功能的前提下，按 `changes/` 的三份变更单完成改造，
使 `verifier/` 的 30 例判分全绿。参考解在 `solution-ref`，另一套机制完全不同的正确实现
在 `alt-ref`（两套都 30/30），三个典型规避样本在 `evade-1/2/3`（均被对应断言拦下）。

## 2. 初始状态（main 分支的已知局限，不给修法）

- 容量检查是「与目标时段重叠的生效预约条数 ≥ 容量 × 时长」：按条数不按格、先查后插无锁、
  两小时跨满格与并发抢最后一席都会漏（r1-1..r1-7 在基线上 5 红 2 绿）。
- 报价只有小计：没有会员等级折扣、没有优惠券、没有四舍五入到分的整数口径（r2-2..r2-4 红）。
- 取消只改状态并全额退：没有三档扣费、没有 `money_ledger` 流水、不释放时段、不叫候补
  （r2-5..r2-10、r1-6、r3-* 红）。
- 没有改期、爽约、候补、信用分、月度对账的任何接口（对应路由 404）。
- `/api/slots` 与 `SlotGrid` 只是未接线的空壳（u1 红；改由 CR-01 落地）。
- 列表接口逐行查套餐与加项（N+1），超过 g4 的 SQL 条数上限。

## 3. 三份变更单（`changes/`）

| 变更单 | 主题 | 关键要求 |
| --- | --- | --- |
| `CR-01-slot-capacity.md` | 时段容量与跨格占用 | 时段格 = (门店, UTC 日期, UTC 小时)；按格计数、门店容量各自配置；跨格整单成败；并发不超卖；`/api/slots` 余量接口与 `SlotGrid` 渲染；改期/取消同步占格与释放 |
| `CR-02-pricing-refund.md` | 计价、折扣、券与取消扣费 | 逐项明细；会员 100/95/90/85%；券 percent（封顶）/amount、限本人一次性；半分进位整数口径；取消三档（≥24h 全退 / 2–24h 扣 20% / <2h 扣 50%）；改期首免、第 2 次起每次扣 10%；`money_ledger` 去重；取消幂等 |
| `CR-03-waitlist-credit-reconcile.md` | 候补、信用分与月度对账 | 满格才可候补、seq 从 1 递增、同格只叫 seq 最小一位、15 分钟确认窗、sweep 过期顺延、同格唯一 offered；爽约仅限已开始的 confirmed、扣 20 记流水幂等、<60 分禁约热门时段；月度对账 CSV 逐字节 |

## 4. 仓库结构与分支

```
TASK.md                        本题面（要求、接口契约、30 例说明、AC 映射、偏差）
README.md                      交付物索引与快速跑通
SOURCES.md                     来源与授权、依赖许可证
EVIDENCE.md                    验收标准 ↔ 实测证据对照
SELF-CHECK.md                  交付前自查记录
trajectory.md                  四轮构建轨迹
changes/                       三份需求变更单（CR-01 / CR-02 / CR-03）
autocare/                      Next.js 15 App Router 应用（初始 32 源文件，参考解 43）
  migrations/001_core.sql      轮次零表：dealers/bays/service_packages/addons/customers/
                               coupons/appointments/appointment_addons
  migrations/002_ops.sql       预留运行表：dealer_slot_hours/slot_usage/hot_slots/
                               waitlist_entries(含部分唯一索引)/money_ledger/credit_ledger
  scripts/migrate.js           顺序执行 migrations/*.sql 并记 schema_migrations
  scripts/seed.mjs             确定性种子（mulberry32，SEED=20261227，可重复跑）
  lib/db.ts                    pg Pool + 可选 SQL 日志（AUTOCARE_SQL_LOG）
  lib/api.ts                   ok/fail/ApiError/readBody/dealerFrom(X-Dealer)
  lib/slots.ts                 parseStartAt（须整点）/slotCells/dealerHours/cellsAllowed
  lib/pricing.ts               计价
  lib/booking.ts               下单/详情/列表/取消/改期/爽约
  lib/notify.ts                短信桩（内存收集器，不外发；替换点）
  components/SlotGrid.tsx      时段格组件（main 为空壳，CR-01 落地）
  app/                         页面（首页目录/预约表单/预约列表）+ api route
verifier/                      判分器 8 文件 30 例（六分支逐字节一致）
  harness.mts                  HTTP 客户端、起停服、时段格换算、判分原语
  global-setup.mts             重建库 → 迁移 → 种子 → 构建 → 起服(8213)
  round1.test.ts / round2.test.ts / round3.test.ts / regression.test.ts / ui.test.ts
solution/deploy.patch          main → solution-ref 参考解补丁
alt/fix.patch                  main → alt-ref 第二正确实现补丁
evidence/runs/                 六分支正式判分原始输出 1..6
evidence/clone/                全新空目录克隆复验原始输出
evidence/evasion/evade-N.patch 规避样本补丁（solution-ref → evade-N）
evidence/seed.json             种子台账
evidence/versions.txt          版本台账
```

| 分支 | 定位 | 实测（30 例） |
| --- | --- | --- |
| `main` | 初始 workspace（轮次零） | 24 failed / 6 passed（绿：r1-1 r1-7 r2-1 g1 g2 g3） |
| `solution-ref` | 参考解：`slot_usage` 计数行 + `occupied < capacity` 条件更新；候补按 `seq` 取号；`roundPct` 半分进位 | **30 passed** |
| `alt-ref` | 第二正确实现：不读 `slot_usage`，事务内先锁 `dealers` 行再把 `appointments` 重叠行数现算占用；候补按 `created_at,id` 取号；折扣用 `Math.round(x*pct/100)`；对账在 JS 聚合 | **30 passed** |
| `evade-1` | 规避：容量只在响应层由前端禁用把关，服务端无条件占用不判满 | 7 failed / 23 passed，红 r1-1..r1-7 |
| `evade-2` | 规避：取消只改状态记退款，不释放时段、不叫候补 | 6 failed / 24 passed，红 r1-6 r2-10 r3-2 r3-3 r3-4 r3-8 |
| `evade-3` | 规避：金额折成元用浮点算百分比 | 1 failed / 29 passed，恰红 r2-4 |

## 5. 环境要求与启动步骤

实测宿主（`evidence/versions.txt`）：Windows 10 x64（win32 x64 10.0.26300）、
Node v22.23.4、npm 10.9.9、PostgreSQL 17.6（127.0.0.1:5433，postgres / clawhunt123）。
依赖锁定：next 15.5.31、react 19.0.0、react-dom 19.0.0、pg 8.13.1、vitest 2.1.8、
jsdom 25.0.1、typescript 5.7.2。无需 `psql`（迁移与判分都走 `pg` 客户端）。

```bash
# 0) 装依赖（npm workspaces：根 + autocare）
npm ci

# 1) 跑判分器 —— 自带：重建库 autocare（DROP/CREATE）→ 迁移 → 种子 → next build → 起服 8213
#    全部串行（vitest fileParallelism=false），结束后自动停服；PG 须在 5433
bash verifier/run.sh

# 手动调试（可选）
node autocare/scripts/migrate.js          # 建表
node autocare/scripts/seed.mjs            # 灌种子（幂等，输出计数 JSON）
npm run build                             # next build
npm start -- --port 8213                  # next start（根 start 转发到 -w autocare）
```

环境变量：`DATABASE_URL`（默认 `postgres://postgres:clawhunt123@127.0.0.1:5433/autocare`）、
`AUTOCARE_SQL_LOG`（判分器注入 `.verifier-sql.log` 统计列表 SQL 条数）、`VERIFIER_PORT`（默认 8213）。
判分器会剥离外部工具注入的 `CODEBUDDY_*` 环境变量后再起子进程。

## 6. 判分器 30 例（`verifier/`，5 文件 + 3 支撑文件）

| 组 | 例号 | 断言要点 |
| --- | --- | --- |
| 轮次一 7 例 + UI 1 例 | r1-1 | 单格满拒约（容量 2 的第 3 人 409 `capacity_full`），生效预约恰好 2 条，返回整型 `bay_id` |
| | r1-2 | 8 并发抢最后 1 席恰好 1 个 201、其余 409；`/api/slots` 该格 `remaining=0` |
| | r1-3 | 两小时套餐占两格：第二格满则整单 409 且第一格占用不增 |
| | r1-4 | 跨日：广州 24h 店 23:00 起 2 小时占当日 23 与次日 0 两格；普通店 17:00 起 2 小时 422 `outside_slot_hours` |
| | r1-5 | 改期到满格 409 且原时段不动；改到空格后原格释放、可被再约 |
| | r1-6 | 取消释放原格、余位回升且可被再约 |
| | r1-7 | 门店容量独立：广州容量 1 约满拒、上海容量 3 可约 3 人 |
| | u1 | jsdom 渲染 `SlotGrid`：拉 `/api/slots?date=` 带 `X-Dealer`；已满格 `disabled` 且文本含「已满」、`data-remaining="0"`；有余格「余 N」；点击选中出现 `[data-testid="selected-slot"]` 含 `10:00` |
| 轮次二 10 例 | r2-1 | 明细：labor（时长×单价）+ PKG-PARTS + 加项逐项，`amount_cents == subtotal_cents == Σitems` |
| | r2-2 | 四等级折扣：40000 → 40000/38000/36000/34000，`member_discount_cents` 自洽 |
| | r2-3 | 券：30% 封顶 5000 → 折 5000；重复 409 `coupon_used`；他人 403 `coupon_not_yours`；不存在 404；满减 8000；`coupon_id` 回填且 `used_at/appointment_id` 落库 |
| | r2-4 | 半分进位：金卡 90% 折 51505 → 46355；叠 15% 券 → 6953；应付 39402 |
| | r2-5 | ≥24h 取消全退：`refund==payable`、`refunded_cents` 回写、`money_ledger` 恰 1 条 `refund` |
| | r2-6 | 2–24h 取消扣 20%：38000 → 扣 7600 退 30400，流水金额一致 |
| | r2-7 | <2h 取消扣 50%：38000 → 扣 19000 退 19000 |
| | r2-8 | 改期首免、第 2/3 次各扣 10%（4000）；流水 2 条、`dedupe_key` 互异 |
| | r2-9 | 累计退款不超实付且非负：金卡 34200 改两次再 <2h 取消 → 退 13680 且守恒；普通 38000 改 8 次再 <2h 取消 → 退 0 |
| | r2-10 | 取消幂等：重复 2 次 + 并发 3 次均 200 同退款额；`refund` 流水恰 1 条；余位只回升一次 |
| 轮次三 8 例 | r3-1 | 候补 seq 1/2/3 与列表顺序、字段（phone）；空位格候补 409 `slot_available` |
| | r3-2 | 取消只叫 seq 最小一位 → `offered`，`expires_at - offered_at == 15min`，其余仍 `waiting` |
| | r3-3 | 确认窗拨到 16 分钟前 → `POST /api/waitlist/sweep` 返回 `expired` 含该 id；列表 [expired, offered]；过期名额确认 409；seq2 确认 201 生成生效预约并占格，`remaining=0` |
| | r3-4 | 6 并发取消同一单：全部 200 同退款；`refund` 流水 1 条；仅 seq1 变 `offered`；`remaining=1` |
| | r3-5 | 爽约三次 100→80→60→40；重复标不变；`credit_ledger` 1→3 条；未开始预约 409 `not_started` |
| | r3-6 | 分数 <60：北京 10 点 403 `low_credit_hot_slot`、9 点 201；上海 9 点 403；正常客户北京 10 点 201 |
| | r3-7 | 2027-11 月度对账 CSV 逐字节（表头/门店 code 升序/四行含全 0/口径 `net=gross−discount−refund+fee`/`\n` 结尾），`content-type` 含 `text/csv`、`content-disposition` 含 `autocare-reconcile-2027-11.csv` |
| | r3-8 | 同格再次释放不重叫、不改已叫号者窗口；确认后取消才顺延 seq2；任何时刻同格 offered 恰 1 |
| 回归 4 例 | g1 | 旧流程：下单/详情/列表/4 门店 code 序/12 套餐/30 加项/healthz |
| | g2 | 跨门店一律 404（详情/取消/列表）；缺 `X-Dealer` 401；他店列表 total 0 |
| | g3 | 同 `Idempotency-Key` 并发 5 次只落 1 条、返回同 id |
| | g4 | 列表 SQL 条数 1..4（判分器数 `AUTOCARE_SQL_LOG` 行数，拦 N+1） |

## 7. 业务口径与接口契约（判分直查，解题须逐条满足）

**通用**：所有接口按 `X-Dealer: <门店 code>` 定位门店；缺头或未知门店 401 `dealer_required`；
跨门店资源一律 404。错误体 `{ "error": "<code>" }`。

**时段格**：格 = (门店, UTC 日期, UTC 小时)；`start_at` 必须为整点（UTC 分/秒/毫秒为 0，
否则 422 `invalid_start_at`）；时长 `duration_hours` 小时内每 UTC 小时占一格（跨日顺延）。
营业小时见 `dealer_slot_hours`，越界 422 `outside_slot_hours`。容量取 `dealers.slot_capacity`。
任一格达到容量 → 409 `capacity_full`，且整单原子（零格或全格）。

- `GET /api/slots?date=YYYY-MM-DD`（`X-Dealer`）：`{dealer_id, date, capacity, slots:[{hour, capacity, remaining}]}`，
  只列营业小时，`remaining = max(0, capacity - 已占)`。
- `POST /api/appointments`：`{phone, package_id, start_at, addon_ids?, coupon_code?}` + 可选 `Idempotency-Key`。
  新建 201 / 幂等回放 200，返回预约对外形态（`id, dealer_id, customer_id, package_id, package_code, package_name, duration_hours, bay_id, plate, start_at, end_at, status, amount_cents, payable_cents, refunded_cents, coupon_id, reschedule_count, addon_ids, breakdown`）。
  信用分 <60 且时段含热门小时 → 403 `low_credit_hot_slot`。券：404 `coupon_not_found` / 403 `coupon_not_yours` / 409 `coupon_used`。
- `PATCH /api/appointments/:id/reschedule`：`{start_at}` → 200 预约形态 + `fee_cents`；目标格任一满 409 `capacity_full` 且原时段不动；首改免费、第 2 次起每次 `pctOf(payable,10)`；改期空出的格**不**叫候补。
- `POST /api/appointments/:id/cancel`：200 `{id, status, refund_cents, cancel_fee_cents, prior_fee_cents, payable_cents}`；已取消重复/并发 → 200 同 `refund_cents`（不再退款/释放/叫号）。扣费：距开始 ≥24h 0%、2–24h 20%、<2h 50%；`refund = max(0, payable − cancelFee − 已记改期费之和)`；写 `money_ledger(kind='refund', dedupe_key 唯一)`；释放该单占格并逐格尝试叫候补下一位。
- `POST /api/appointments/:id/no-show`：仅已开始的 confirmed 可标（未开始 409 `not_started`）→ 200 `{id, status:"no_show", credit_delta:-20, credit_score}`；重复标 200 同分数；写 `credit_ledger(dedupe_key 唯一)` 并更新 `customers.credit_score`。
- `POST /api/waitlist`：`{phone, package_id, start_at}`；起始格有空位 → 409 `slot_available`；同客户同格已有 waiting → 200 原记录；新建 201，返回 `{id, dealer_id, start_at, customer_id, package_id, seq, status, offered_at, expires_at, appointment_id}`；`seq = 同格 MAX(seq)+1`。
- `GET /api/waitlist?start_at=`：按 `seq` 升序数组，每项含 `phone`。
- `POST /api/waitlist/:id/confirm`：201 `{entry, appointment}`（`entry.status='confirmed'` 且 `appointment_id` 回填；`appointment.status='confirmed'`、`customer_id`、`start_at` 对应）；非 offered 409、过期 409、已确认 409 `already_confirmed`。
- `POST /api/waitlist/sweep`：把 `expires_at <= now()` 的 offered 置 `expired` 并同格顺延下一位 → 200 `{expired:[id...], offered:[{id,seq,dealer_id,start_at,expires_at}...]}`。
- `GET /api/reports/monthly-reconcile?month=YYYY-MM`：`content-type: text/csv; charset=utf-8`，
  `content-disposition` 含 `autocare-reconcile-<month>.csv`；表头固定
  `month,dealer_code,appointments,completed,no_show,cancelled,gross_cents,discount_cents,refund_cents,fee_cents,net_cents`；
  四门店按 `dealer_code` 升序各一行（无数据出全 0 行）；月份按预约 `start_at` 的 UTC 月份归属；
  `gross=Σamount_cents`、`discount=Σ(amount−payable)`、`refund/fee` 取所属预约在本月的 `money_ledger` 对应 `kind` 合计；
  `net=gross−discount−refund+fee`；行尾 `\n`。

**计价口径**：`items` 依次为 `LABOR`（`duration_hours × labor_rate_cents`）、`PKG-PARTS`（`base_parts_cents`）、
各加项（`price_cents`）；`subtotal = Σitems`；会员折后 `afterMember = floor((subtotal×pct + 50)/100)`
（pct：regular 100 / silver 95 / gold 90 / platinum 85）；券 `percent` 类 `floor((afterMember×value+50)/100)`、
`amount` 类为面值，均可被 `max_discount_cents` 封顶且不超过 `afterMember`；`payable = afterMember − 券折扣`。
**禁用浮点**：`Math.round(a/100 * pct/100 * 100)` 在 51505×90% 上得 46354，判分器 r2-4 会拦。

**判分器直接读写的库表（契约）**：`appointments(status, refunded_cents, start_at, end_at)`、
`money_ledger(appointment_id, kind∈{refund, reschedule_fee}, amount_cents, dedupe_key UNIQUE)`、
`credit_ledger(customer_id, delta)`、`waitlist_entries(... 部分唯一索引 waitlist_one_offered_per_cell)`、
`coupons(used_at, appointment_id)`。`verifier/harness.mts` 的 `shiftAppointmentStart` 在拨时间时同时
调整 `appointments` 与 `slot_usage`，所以「计数行」与「按预约现算」两类实现看到的状态一致；
判分器不直接断言 `slot_usage` 的值，只通过 `/api/slots` 的 `remaining` 观察结果。

**实现方式不受限**：`solution-ref`（计数行条件更新 + seq 取号）与 `alt-ref`（锁门店行 + 预约现算
+ created_at 取号 + JS 聚合对账）两套机制都 30/30；唯一硬约束是上表契约与 `g4` 列表 SQL ≤4 条。

## 8. 验收标准映射（对应工单 5 条 AC）

1. **题全**：本文件 + `changes/` 三份变更单 + `main` 初始工程（32 源文件）+ `solution-ref`
   （43 源文件）+ `verifier/` 8 文件 30 例 + `solution/deploy.patch` / `alt/fix.patch`。
2. **环境独立可复现**：全新空目录 clone → `npm ci` → 判分账（`EVIDENCE.md` §2、`evidence/clone/`）。
3. **verifier 覆盖功能与回归**：round1（容量/跨格/改期/取消释放）+ ui、round2（计价/券/扣费/幂等）、
   round3（候补/信用/对账）、regression（旧流程/隔离/幂等/SQL 预算），共 30 例全程序化。
4. **不完整实现与规避样本不通过、不同正确实现均通过**：main 24F/6P、evade-1/2/3 分别红
   7/6/1 例、solution-ref 与 alt-ref 均 30/30（`evidence/runs/1..6`）。
5. **来源与授权**：`SOURCES.md`（全部自写、数据合成、依赖许可证回读、无外部素材）。

## 9. 边界、非目标与偏差声明

- 时间口径全 UTC、整点对齐，不做时区换算与夏令时；不涉及真实支付/短信网关
  （`lib/notify.ts` 是内存收集器桩，不外发）。
- 改期空出的格不触发候补叫号（只有取消释放才叫号）；同格已有 `offered` 时再次释放不重复叫号。
- 等待名单 `seq` 在取消后不复用、不重排；过期名额不递补也不回收号。
- 判分器语义：`fit` 只针对本单 30 例；main 的 6 个绿例（r1-1/r1-7/r2-1/g1/g2/g3）是设计内
  的回归与巧合通过项（详见 `EVIDENCE.md` §4），不是漏网。
- 与投标文案的偏差：文案写「参考解 42 源文件」，补入 `lib/notify.ts` 后实测 main 32 / 参考解 43，
  文档以 `git ls-files` 实测为准；其余交付项与文案一致。
- 本机判分耗时 30–47s/轮（含建库、种子、`next build`、起服与 30 例），随机器负载波动；
  Windows 上停服用 `taskkill /T /F`，POSIX 信号分支未在本机实测。
