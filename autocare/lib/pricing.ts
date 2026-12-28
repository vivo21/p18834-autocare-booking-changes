// 计价（第二实现）：仍全部以「分」为整数运算，但取整用 Math.round(x*pct/100)。
// 对非负整数 x，Math.round 与 floor((x+50)/100) 同为半数进位，结果逐分一致。
export type QuoteItem = {
  kind: "labor" | "part" | "addon";
  code: string;
  label: string;
  qty: number;
  unit_cents: number;
  subtotal_cents: number;
};

export type Breakdown = {
  items: QuoteItem[];
  subtotal_cents: number;
  member_discount_cents: number;
  coupon_discount_cents: number;
  payable_cents: number;
};

export type PackageRow = {
  id: number;
  code: string;
  name: string;
  duration_hours: number;
  labor_rate_cents: number;
  base_parts_cents: number;
};

export type AddonRow = {
  id: number;
  code: string;
  name: string;
  kind: string;
  price_cents: number;
};

export type CouponRow = {
  id: number;
  code: string;
  kind: "percent" | "amount";
  value: number;
  max_discount_cents: number | null;
  customer_id: number;
  used_at: Date | string | null;
  appointment_id: string | number | null;
};

export function memberPct(level: string): number {
  switch (level) {
    case "platinum":
      return 85;
    case "gold":
      return 90;
    case "silver":
      return 95;
    default:
      return 100;
  }
}

// 以分为单位的百分比取整：半数进位。
export function pctOf(amountCents: number, pct: number): number {
  return Math.round((amountCents * pct) / 100);
}

export function couponCut(afterMember: number, coupon: CouponRow | null): number {
  if (!coupon) return 0;
  const raw =
    coupon.kind === "percent" ? pctOf(afterMember, coupon.value) : Math.trunc(coupon.value);
  const capped =
    coupon.max_discount_cents === null || coupon.max_discount_cents === undefined
      ? raw
      : Math.min(raw, coupon.max_discount_cents);
  // 券不得把应付扣成负数
  return Math.max(0, Math.min(capped, afterMember));
}

export function quote(
  pkg: PackageRow,
  addons: AddonRow[],
  memberLevel: string = "regular",
  coupon: CouponRow | null = null
): Breakdown {
  const items: QuoteItem[] = [
    {
      kind: "labor",
      code: "LABOR",
      label: `工时费（${pkg.duration_hours} 小时）`,
      qty: pkg.duration_hours,
      unit_cents: pkg.labor_rate_cents,
      subtotal_cents: pkg.duration_hours * pkg.labor_rate_cents
    },
    {
      kind: "part",
      code: "PKG-PARTS",
      label: "套餐配件",
      qty: 1,
      unit_cents: pkg.base_parts_cents,
      subtotal_cents: pkg.base_parts_cents
    }
  ];
  for (const a of addons) {
    items.push({
      kind: "addon",
      code: a.code,
      label: a.name,
      qty: 1,
      unit_cents: a.price_cents,
      subtotal_cents: a.price_cents
    });
  }
  const subtotal = items.reduce((acc, it) => acc + it.subtotal_cents, 0);
  const afterMember = pctOf(subtotal, memberPct(memberLevel));
  const couponDisc = couponCut(afterMember, coupon);
  return {
    items,
    subtotal_cents: subtotal,
    member_discount_cents: subtotal - afterMember,
    coupon_discount_cents: couponDisc,
    payable_cents: afterMember - couponDisc
  };
}
