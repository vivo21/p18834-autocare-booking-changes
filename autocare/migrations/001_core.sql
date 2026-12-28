-- 轮次零核心表：门店 / 工位 / 套餐 / 加项 / 客户 / 优惠券 / 预约。
-- 六分支共用同一套 schema；改动 schema 不视为解题。

CREATE TABLE dealers (
  id serial PRIMARY KEY,
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  city text NOT NULL,
  slot_capacity integer NOT NULL CHECK (slot_capacity BETWEEN 1 AND 10)
);

CREATE TABLE bays (
  id serial PRIMARY KEY,
  dealer_id integer NOT NULL REFERENCES dealers(id),
  code text NOT NULL,
  UNIQUE (dealer_id, code)
);

CREATE TABLE service_packages (
  id serial PRIMARY KEY,
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  duration_hours integer NOT NULL CHECK (duration_hours BETWEEN 1 AND 4),
  labor_rate_cents integer NOT NULL CHECK (labor_rate_cents >= 0),
  base_parts_cents integer NOT NULL CHECK (base_parts_cents >= 0)
);

CREATE TABLE addons (
  id serial PRIMARY KEY,
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('part', 'labor')),
  price_cents integer NOT NULL CHECK (price_cents >= 0)
);

CREATE TABLE customers (
  id serial PRIMARY KEY,
  phone text NOT NULL UNIQUE,
  name text NOT NULL,
  plate text NOT NULL,
  member_level text NOT NULL DEFAULT 'regular'
    CHECK (member_level IN ('regular', 'silver', 'gold', 'platinum')),
  credit_score integer NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE coupons (
  id serial PRIMARY KEY,
  code text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('percent', 'amount')),
  value integer NOT NULL CHECK (value > 0),
  max_discount_cents integer CHECK (max_discount_cents IS NULL OR max_discount_cents > 0),
  customer_id integer NOT NULL REFERENCES customers(id),
  used_at timestamptz,
  appointment_id bigint
);

CREATE TABLE appointments (
  id bigserial PRIMARY KEY,
  dealer_id integer NOT NULL REFERENCES dealers(id),
  customer_id integer NOT NULL REFERENCES customers(id),
  package_id integer NOT NULL REFERENCES service_packages(id),
  bay_id integer REFERENCES bays(id),
  plate text NOT NULL,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'confirmed'
    CHECK (status IN ('confirmed', 'completed', 'cancelled', 'no_show')),
  amount_cents integer NOT NULL CHECK (amount_cents >= 0),
  payable_cents integer NOT NULL CHECK (payable_cents >= 0),
  refunded_cents integer NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0),
  coupon_id integer REFERENCES coupons(id),
  reschedule_count integer NOT NULL DEFAULT 0 CHECK (reschedule_count >= 0),
  idem_key text UNIQUE,
  breakdown jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX appointments_dealer_start_idx ON appointments (dealer_id, start_at);
CREATE INDEX appointments_customer_idx ON appointments (customer_id);

CREATE TABLE appointment_addons (
  appointment_id bigint NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  addon_id integer NOT NULL REFERENCES addons(id),
  price_cents integer NOT NULL,
  PRIMARY KEY (appointment_id, addon_id)
);
