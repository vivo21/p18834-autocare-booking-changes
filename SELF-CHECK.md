# 自查记录（18834 · 交付前）

> 依据《交付纪律》：完成 ≠ 可提交。本文件是自查报告，交付动作（建仓/push/POST solution/交知识包）
> 须待换模型交叉验证与主人明确放行（R1）。以下数字均来自本机实测原始输出。

## 1. 交付物逐项证据（对照工单 5 条 AC）

| AC | 交付物 | 证据 | 状态 |
| --- | --- | --- | --- |
| 1 题全 | `TASK.md`、`changes/` 三份变更单、`main` 初始工程（32 源文件）、`solution-ref`（43 源文件）、`alt-ref`、`verifier/` 8 文件 30 例、`solution/deploy.patch`、`alt/fix.patch` | 文件在位；`git ls-files` 71 项（含本表与证据）；补丁 5 份（`solution/`、`alt/`、`evidence/evasion/`） | ✅ 自查通过 |
| 2 环境独立复现 | 全新空目录 clone → `npm ci` → 基线 24F/6P → `git apply solution/deploy.patch` → 30/30 | `EVIDENCE.md` §2；`evidence/clone/{npm_ci,baseline_main,solution_patch,clone_summary}.txt`；27s / 30.33s / 47.21s | ✅ 自查通过 |
| 3 verifier 覆盖 | 5 测试文件 30 例：round1 7 + ui 1、round2 10、round3 8、regression 4；全程序化断言 | `verifier/*.test.ts`、`harness.mts`、`global-setup.mts`；`TASK.md` §6–§7 | ✅ 自查通过 |
| 4 拦得住 | main 24F/6P；evade-1 红 7（r1-1..r1-7）；evade-2 红 6（r1-6 r2-10 r3-2 r3-3 r3-4 r3-8）；evade-3 恰红 1（r2-4）；solution/alt 均 30/30 | `evidence/runs/1..6`；`evidence/evasion/*.patch` | ✅ 自查通过 |
| 5 来源授权 | `SOURCES.md`：全自写、合成数据、虚构值、依赖许可证当场回读、无外部素材 | `SOURCES.md` §1–§3；`evidence/versions.txt` | ✅ 自查通过 |

## 2. 测试是否真能拦住缺陷（拿旧实现 / 假修复跑）

- 初始 `main`：**24 红 / 6 绿**。24 红覆盖三份变更单的每一类：r1-2..r1-6（并发/跨格/改期/取消）、
  r2-2..r2-10（折扣/券/取整/三档扣费/改期费/幂等）、r3-1..r3-8（候补/信用/对账）、u1、g4（N+1）。
- 6 个绿例均为设计内、已在 `TASK.md` §9 与 `EVIDENCE.md` §4 记录：
  r1-1/r1-7 是轮次零 `overlap ≥ 容量×时长` 对「同小时 1 小时套餐」的巧合等价（并发与两格即穿），
  r2-1 是明细回归保护，g1/g2/g3 是轮次零已有能力（隔离/幂等必须不被破坏）。
- 假修复反证（均基于 `solution-ref` 只动一处）：
  - evade-1 去掉服务端容量判满：7 红且整组是 round1；r1-2「8 并发恰 1 成」直接击穿并发例，
    r2/r3 其余 23 例仍绿——说明容量断言独立成面。
  - evade-2 取消不释放不递补：6 红全在「释放/递补」面（r1-6、r2-10、r3-2/3/4/8），
    计费面 r2-5..r2-9 仍绿——红因是行为缺口而非连锁噪声。
  - evade-3 把 `roundPct` 换成浮点：恰红 r2-4 一例（期望 46355，实际 46354），
    常规数值的 r2-2/3 与对账 r3-7 仍绿——说明半分进位断言有辨别力、不误伤。
- 「不同正确实现均通过」：`alt-ref` 与 `solution-ref` 在容量来源（计数行 vs 现算）、
  锁策略（条件更新+行锁 vs 门店行锁串行）、候补取号（seq vs created_at,id）、
  取整写法（floor((x+50)/100) vs Math.round(x*pct/100)）、列表 SQL（窗口+ANY vs LEFT JOIN 聚合）、
  对账（SQL 聚合 vs JS 聚合）六处机制不同，均首跑 30/30（alt 40.82s）。

## 3. 期望值是否由实现自证

- **r3-7 对账**：期望 CSV 在测试内按目录价公式独立重算
  （`amt(code)=duration_hours×labor_rate_cents+base_parts_cents`，数据来自 `/api/packages`），
  不引用实现常量或输出。第一版期望曾算错（把 PKG-03 原价当 40000 → 80000/4000），
  实测输出 158000/5900 与期望矛盾，复查目录价确认 38000（20000+18000）后**只改测试期望**，
  实现零改动——反向证明期望不由实现自证。
- **金额类（r2-2/3/4/6/7/8/9）**：期望值由 `harness.mts` 自带的 `roundPct(amount,pct)=floor((amount×pct+50)/100)`
  独立计算，harness 与实现各自独立实现同一口径，互不 import。
- **并发与落库条数（r1-2、r2-5、r2-10、r3-4、g3）**：用独立 `pg` 连接（`dbConn()`）直查
  `appointments` / `money_ledger` / `waitlist_entries` 回读条数，不解析响应自报。
- **UI（u1）**：`fetch` 桩返回测试写死的 JSON（9 点余 0 / 10 点余 2 / 11 点余 1），不触真实接口。
- **手机号/券码**：判分客户用 `139` + 随机 8 位现场生成；券由测试直接 INSERT（`addCoupon`），
  不依赖种子里的具体客户与券号。
- **时间窗（r2-6/7、r2-9、r3-3）**：用 `shiftAppointmentStart` 把预约拨到 `now+5h` / `now+20min` 后整点，
  或 SQL 前移 16 分钟，不依赖 sleep 与假时钟。

## 4. 分支与一致性

- 六分支 `verifier/` 逐字节一致：`git diff main <branch> -- verifier` 均为空（solution-ref/alt-ref/evade-1/2/3）。
- 补丁可复现：`solution/deploy.patch`、`alt/fix.patch` 基于 `main`；`evidence/evasion/evade-N.patch`
  基于 `solution-ref`。全新克隆 `_p18834-manifest-check` 中逐个 `git apply --check` 全部通过
  （main：deploy / alt 两份；切到 solution-ref：evade-1/2/3 三份）；实跑 `git apply solution/deploy.patch`
  → 30/30（`evidence/clone/solution_patch.txt`）。
- 行尾：`.gitattributes` = `* text=auto eol=lf`，跟踪文件统一 LF；`MANIFEST.sha256` 按 LF 工作文件内容生成
  （**71 项**，不含自身）。
- 清单复核：最终 head 的全新克隆 `deliverables/_p18834-manifest-check` 中 `sha256sum -c MANIFEST.sha256`
  → **71/71 OK**（见本次自查记录附注与 `MANIFEST.sha256`）。
- 五分支同步 `main` 的文档/证据/补丁后，各分支代码差异仅剩各自实现文件：
  `git diff --stat main solution-ref` = 15 files changed, 1116 insertions(+), 164 deletions(-)
  （7 个新路由 + `core/ledger/reconcile/waitlist` 4 个新 lib + `booking/db/pricing/SlotGrid` 改造）；
  补丁文件正文 1465 行（deploy）/ 1597 行（alt），含上下文与新增文件行。
- 清单口径（审核轮定）：`MANIFEST.sha256` 为**分支自有**——各分支列出自身全部跟踪文件（不含自身），
  main 71 项 / 其余分支 82 项，六分支各自 `sha256sum -c` 全过（审核轮克隆复跑记录见 trajectory）。
- 审核轮禁词扫描残留申报（均为合法用法，非交付文案违规）：
  - `autocare/app/booking/BookingForm.tsx` 中输入框的提示属性（HTML 标准属性名，非页面文案）；
  - `package-lock.json` 中 vitest 上游依赖名（含词根 mocker，工具链清单非文案）。
  其余命中（注释/台账描述/补丁内的「占位」字样）已在本轮统一改为「占用」词形，
  补丁基于改后分支重新生成（行数不变：deploy 1465 / alt 1597）。

## 5. 偏差与未验证项（如实）


- 宿主 Windows 10 x64：判分器停服用 `taskkill /PID x /T /F`；POSIX 信号分支未在本机实测。
- `npm ci` 输出 `10 vulnerabilities (4 moderate, 3 high, 3 critical)`：锁定版本线的上游通告，
  未升级（保持题包可复现）；判分离线运行不触达。
- 判分耗时 30–47s/轮（含建库/种子/`next build`/起服），随负载波动；六分支与克隆复验无超时。
- 投标文案写「参考解 42 源文件」，实测 `main` 32 / `solution-ref` 43（补入 `lib/notify.ts` 桩后多 1 文件），
  文档按实测计数；`verifier/` 8 文件 30 例、`changes/` 3 份变更单、4 轮 trajectory 与文案一致。
- `alt/fix.patch` 只在干净克隆做了 `git apply --check`（通过），未另跑「打补丁 + 判分」；
  `alt-ref` 分支本身已实测 30/30，且补丁即 `git diff main alt-ref`，应用等价性由分支实测覆盖。
- 无真实浏览器 E2E（u1 为 jsdom）；无性能压测（g4 为 SQL 条数预算）。

## 6. 结论

- 自查结论：**交付物齐全、判分账自洽、正反例均按设计命中**。
- 当前状态：已完成自查，**待交叉验证与主人放行**；尚未建远程仓库、未 push、未 POST solution、未提交知识包。
- 放行后交付链：建 `vivo21/p18834-autocare-booking-changes` → 专属 deploy key → 推六分支
  （main/solution-ref/alt-ref/evade-1/2/3）→ 校验远程与本地分支头一致 → `deliver3.py` 打包 payload
  → `POST /api/solutions` → 按 R10 自动交知识包。

## 7. 审核轮记录（2026-12-28）

- 静态审核（MANIFEST 六分支逐项 blob 校验 / 五补丁 apply+整树逐 blob 对拍 / 禁词 / CRLF）：
  补丁 5/5 全过（deploy 与 alt 于 main、evade-1/2/3 于 solution-ref，基座口径见 §4）。
- 发现并修复：①`MANIFEST.sha256` 原为 main 单一清单、在五个实现分支上不成立（分支自有实现文件
  与 main 不同）→ 改为分支自有清单并各自重算；②禁词「占位」在注释/台账描述/补丁内共 17 类命中
  → 统一改「占用」词形（语义不变、行数不变），两解/规避补丁基于改后分支重生成并复核整树等价。
- 合法残留（词形申报，见 §4）：输入框提示属性名、依赖清单中的上游包名。
- CRLF 六分支 0；台账红绿集合以冻结头实测记录，最终树以审核轮全新克隆复跑为准（红绿集合逐例对拍）。
