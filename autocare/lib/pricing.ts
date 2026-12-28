// 计价（轮次零）：工时费 = 时长 × 工时单价；套餐配件一笔；加项逐个列出。
// 金额全部以「分」为单位的整数，逐项明细可核对。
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

export function buildQuote(pkg: PackageRow, addons: AddonRow[]): Breakdown {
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
  return {
    items,
    subtotal_cents: subtotal,
    member_discount_cents: 0,
    coupon_discount_cents: 0,
    payable_cents: subtotal
  };
}
