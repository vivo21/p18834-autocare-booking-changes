# 变更单 CR-03：候补递补、信用分约束与月度对账

- 提出方：门店运营部、风控组与财务对账组
- 适用版本：autocare 轮次零 + CR-01 + CR-02 之后
- 优先级：P1（空位浪费与爽约成本）

## 背景

热门时段约满后客户只能反复刷新，取消释放出来的空位常常白白浪费；
爽约没有成本，个别客户一个月爽约多次仍能继续占热门时段；
财务每月手工汇总四个门店的流水，口径不一。运营要求把这三件事一次补齐。

## 本轮要求

1. 候补队列：
   - 仅当时段格已满才可入队（有空位 409 `slot_available`）；同格按入队顺序给 `seq`
     从 1 递增，同一客户同格重复入队返回原 waiting 记录（200，不重复占号）。
   - 取消预约释放出空位时，同格只叫 `seq` 最小的 waiting 下一位，置为 `offered`
     并写 `offered_at` / `expires_at`，确认窗 15 分钟。
   - 同一格同一时刻最多只保留一个 `offered`（库内有部分唯一索引兜底黄牛并发）。
     同格再次释放不得重复叫号，也不得重写已叫号者的确认窗。
   - `POST /api/waitlist` 入队、`GET /api/waitlist?start_at=` 按 `seq` 升序列队
     （含客户 phone）、`POST /api/waitlist/:id/confirm` 确认（201，生成生效预约并占格）、
     `POST /api/waitlist/sweep` 把过期 `offered` 置 `expired` 并同格顺延下一位。
   - 过期名额再确认 409；已确认的再确认 409 `already_confirmed`；非 offered 409。
2. 信用分：
   - `POST /api/appointments/:id/no-show` 标记爽约：仅「已开始的 confirmed」可标
     （未开始 409 `not_started`），每次扣 20 分并写 `credit_ledger`，同一单重复标幂等。
   - 客户信用分低于 60 时，不得预约该门店的热门时段（403 `low_credit_hot_slot`），
     非热门时段与其他门店不受限。
3. 月度对账：
   - `GET /api/reports/monthly-reconcile?month=YYYY-MM` 返回 `text/csv` 附件
     `autocare-reconcile-<month>.csv`，表头固定为
     `month,dealer_code,appointments,completed,no_show,cancelled,gross_cents,discount_cents,refund_cents,fee_cents,net_cents`。
   - 四个门店按 `dealer_code` 升序各出一行（无数据的门店出全 0 行）；
     口径按预约 `start_at` 落在当月的记录归属，`net = gross − discount − refund + fee`，
     换行统一 `\n`。

## 验收口径

- 三人候补 seq 1/2/3 按序返回；取消只叫 seq1；16 分钟后 sweep 把 seq2 顺延为 offered；
  过期名额确认 409；并发 6 次取消只退一次、只叫一人。
- 爽约三次 100 → 80 → 60 → 40；重复标不再扣；低于 60 约北京 10 点 403、9 点 201。
- 2027-11 对账：北京 4 单（1 完成 / 1 爽约 / 1 取消全退 / 1 改期两次收 3600 分）、
  深圳 1 单钻卡大保养 88000 → 74800、上海与广州全 0，逐字节匹配期望 CSV。

## 不在本轮

无（本单为需求变更的最后一轮）。
