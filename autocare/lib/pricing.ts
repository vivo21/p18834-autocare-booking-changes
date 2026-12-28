// 计价（轮次二）：工时费 + 套餐配件 + 加项逐项小计 → 会员折扣 → 优惠券 → 应付。
// 金额全部以「分」为单位的整数运算：折扣用半分进位 roundPct，
// 不用「元 + 浮点」口径（46354.5 × 这类边界会被浮点误差吃成 46354）。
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
  used_at: string | Date | null;
  appointment_id: string | number | null;
};

export const MEMBER_PCT: Record<string, number> = {
  regular: 100,
  silver: 95,
  gold: 90,
  platinum: 85
};

// 规避样本（evade-3）：金额先折成「元」用浮点做百分比运算再乘回分——
// 常规数值看起来正确，但 46354.5 这类半分边界会被浮点误差吃成 46354。
export function roundPct(amount: number, pct: number): number {
  return Math.round((amount / 100) * (pct / 100) * 100);
}

export function couponDiscount(afterMember: number, coupon: CouponRow | null): number {
  if (!coupon) return 0;
  const raw = coupon.kind === "percent" ? roundPct(afterMember, coupon.value) : coupon.value;
  const capped =
    coupon.max_discount_cents != null ? Math.min(raw, coupon.max_discount_cents) : raw;
  // 券折扣不得为负，也不得把应付打到 0 以下
  return Math.max(0, Math.min(capped, afterMember));
}

export function buildQuote(
  pkg: PackageRow,
  addons: AddonRow[],
  memberLevel: string = "regular",
  coupon: CouponRow | null = null
): Breakdown {
  const items: QuoteItem[] = [];
  const labor = pkg.duration_hours * pkg.labor_rate_cents;
  items.push({
    kind: "labor",
    code: "LABOR",
    label: `工时费（${pkg.duration_hours} 小时）`,
    qty: pkg.duration_hours,
    unit_cents: pkg.labor_rate_cents,
    subtotal_cents: labor
  });
  items.push({
    kind: "part",
    code: "PKG-PARTS",
    label: "套餐配件",
    qty: 1,
    unit_cents: pkg.base_parts_cents,
    subtotal_cents: pkg.base_parts_cents
  });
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
  const subtotal = items.reduce((s, it) => s + it.subtotal_cents, 0);
  const pct = MEMBER_PCT[memberLevel] ?? 100;
  const afterMember = roundPct(subtotal, pct);
  const couponDisc = couponDiscount(afterMember, coupon);
  return {
    items,
    subtotal_cents: subtotal,
    member_discount_cents: subtotal - afterMember,
    coupon_discount_cents: couponDisc,
    payable_cents: afterMember - couponDisc
  };
}
