-- 轮次一至轮次三用到的运行表：时段容量 / 门店营业小时 / 热门时段 /
-- 候补队列 / 资金流水 / 信用流水。
-- 初始工程已建好这些表但尚未接线（判分契约要求 schema 固定）。

CREATE TABLE dealer_slot_hours (
  dealer_id integer NOT NULL REFERENCES dealers(id),
  slot_hour smallint NOT NULL CHECK (slot_hour BETWEEN 0 AND 23),
  PRIMARY KEY (dealer_id, slot_hour)
);

CREATE TABLE slot_usage (
  dealer_id integer NOT NULL REFERENCES dealers(id),
  slot_date date NOT NULL,
  slot_hour smallint NOT NULL CHECK (slot_hour BETWEEN 0 AND 23),
  capacity integer NOT NULL CHECK (capacity >= 1),
  occupied integer NOT NULL DEFAULT 0 CHECK (occupied >= 0),
  PRIMARY KEY (dealer_id, slot_date, slot_hour)
);

CREATE TABLE hot_slots (
  dealer_id integer NOT NULL REFERENCES dealers(id),
  slot_hour smallint NOT NULL CHECK (slot_hour BETWEEN 0 AND 23),
  PRIMARY KEY (dealer_id, slot_hour)
);

CREATE TABLE waitlist_entries (
  id bigserial PRIMARY KEY,
  dealer_id integer NOT NULL REFERENCES dealers(id),
  start_at timestamptz NOT NULL,
  customer_id integer NOT NULL REFERENCES customers(id),
  package_id integer NOT NULL REFERENCES service_packages(id),
  seq integer NOT NULL CHECK (seq >= 1),
  status text NOT NULL DEFAULT 'waiting'
    CHECK (status IN ('waiting', 'offered', 'confirmed', 'expired')),
  offered_at timestamptz,
  expires_at timestamptz,
  appointment_id bigint REFERENCES appointments(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dealer_id, start_at, seq)
);

-- 同一格同一时刻只允许一个待确认的递补名额。
CREATE UNIQUE INDEX waitlist_one_offered_per_cell
  ON waitlist_entries (dealer_id, start_at) WHERE status = 'offered';

CREATE TABLE money_ledger (
  id bigserial PRIMARY KEY,
  appointment_id bigint NOT NULL REFERENCES appointments(id),
  kind text NOT NULL CHECK (kind IN ('refund', 'reschedule_fee')),
  amount_cents integer NOT NULL CHECK (amount_cents >= 0),
  dedupe_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE credit_ledger (
  id bigserial PRIMARY KEY,
  customer_id integer NOT NULL REFERENCES customers(id),
  delta integer NOT NULL,
  reason text NOT NULL,
  dedupe_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
