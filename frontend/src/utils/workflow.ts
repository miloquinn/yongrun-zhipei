import type { Order, OrderCheck } from '../types';

export function workflowInfo(o: Order) {
  const d = o.delivery || ({} as Order['delivery']);
  const t = o.transfer;
  const service = o.flow?.state;
  const open = Boolean(service && service !== '已结案');
  const map: Record<string, number> = {
    待备货: 2,
    待发车: 3,
    配送中: 3,
    待验收: 3,
    已签收: open ? 4 : 5,
    待再配送: 1,
    异常待跟进: 3,
  };
  const idx = o.status !== '已确认' ? 0 : (map[d?.state || ''] ?? 1);
  const labels = ['接单审核', '采购备货', '仓库分拣', '物流配送', ...(service ? ['售后'] : []), '完成'];
  const status =
    idx === 0
      ? o.status
      : idx === 5
        ? service
          ? '售后结案'
          : '已完成'
        : open
          ? '售后' + service
          : d?.state === '待再配送'
            ? '待再配送'
            : d?.state === '异常待跟进'
              ? '异常待跟进'
              : idx === 1
                ? '待采购'
                : idx === 2
                  ? '待分拣'
                  : d?.state || '待处理';
  const info =
    d?.state === '待再配送' && t
      ? `首批已签收 · ${t.item} ${t.needed}${o.lines[t.deferred ?? 0]?.unit || ''} · ${t.state}`
      : d?.state === '待再配送'
        ? '首批已签收 · 待再配送'
        : d?.returnDate
          ? `再配送 ${d.returnDate}`
          : t?.deferred != null
            ? '首批先送有货商品，缺货另送'
            : '';
  return { status, labels, activeIndex: idx === 5 ? labels.length - 1 : idx, info };
}

export function shipState(o: Order): string {
  return o.delivery?.state || '待排班';
}

export function tripDate(o: Order): string {
  return shipState(o) === '待再配送' ? '再配送时间待定' : o.delivery?.returnDate || o.date;
}

/**
 * Normalize shorthand OCR / user dates like "12-18", "12.16", "12月18日", or "2026-12-18"
 * into the strict "YYYY-MM-DD HH:MM" format required by POST /api/orders.
 */
export function normalizeDeliveryDate(raw: string, defaultTime = '06:30'): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const pad2 = (v: string | number) => String(v).padStart(2, '0');
  const yearNow = new Date().getFullYear();

  // YYYY-MM-DD [HH:MM[:SS]] (also accepts . or / or 年月日)
  const full = s.match(/^(\d{4})[-./年](\d{1,2})[-./月](\d{1,2})日?(?:[\sT]+(\d{1,2}):(\d{2})(?::\d{2})?)?$/);
  if (full) {
    const [, y, m, d, hh, mi] = full;
    const t = hh && mi ? `${pad2(hh)}:${mi}` : defaultTime;
    return `${y}-${pad2(m)}-${pad2(d)} ${t}`;
  }

  // MM-DD / MM.DD / MM/DD / M月D日 [HH:MM]
  const md = s.match(/^(\d{1,2})[-./月](\d{1,2})日?(?:[\sT]+(\d{1,2}):(\d{2})(?::\d{2})?)?$/);
  if (md) {
    const [, m, d, hh, mi] = md;
    const mo = Number(m);
    const dy = Number(d);
    if (mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31) {
      const t = hh && mi ? `${pad2(hh)}:${mi}` : defaultTime;
      return `${yearNow}-${pad2(mo)}-${pad2(dy)} ${t}`;
    }
  }

  return s;
}

export function reviewGroup(order: Order, checks: Record<string, OrderCheck>) {
  if (order.status !== '待审核') return order.status;
  const check = checks[order.id];
  if (!check || check.version !== order.version) return '核对中';
  if (reviewWarning(order, check)) return '单独处理';
  if (check.priceReview) return '集中核价';
  return orderProblems(order, checks).blocked ? '单独处理' : '可确认';
}

function reviewWarning(order: Order, check: OrderCheck) {
  return check.warn || check.lines.find(l => l.level === 'warn')?.text ||
    order.lines.find(l => l.doubt?.trim())?.doubt;
}

export function orderProblems(o: Order, checks: Record<string, OrderCheck>) {
  const ck = checks[o.id];
  if (!ck || ck.version !== o.version) return { blocked: true, text: '核对中' };
  const bad = ck.general.length > 0 || ck.lines.some((l) => l.level === 'block');
  if (bad) return { blocked: true, text: ck.general[0] || ck.lines.find((l) => l.level === 'block')?.text || '需处理' };
  const warning = reviewWarning(o, ck);
  return { blocked: Boolean(warning), text: warning || '可确认' };
}

export function computeMemoAudit(orders: Order[]) {
  const earliest = new Map<string, string>();
  for (const o of orders) {
    for (const l of o.lines) {
      if (!l.note) continue;
      const key = `${o.customer}\0${l.name}`;
      const prev = earliest.get(key);
      if (prev === undefined || o.date < prev) earliest.set(key, o.date);
    }
  }
  return orders.flatMap((o) =>
    o.lines
      .map((l, i) => {
        const n = l.note || '';
        const conflict = [
          ['去皮', '带皮'],
          ['去籽', '不去籽'],
          ['不切', '切块'],
          ['切丝', '切片'],
        ].some(([a, b]) => n.replaceAll(b, '').includes(a) && n.includes(b));
        const earlier = earliest.get(`${o.customer}\0${l.name}`);
        const absent = (!n && earlier !== undefined && earlier < o.date) || (/去皮|去籽/.test(n) && !/带走|带回|留存|丢弃/.test(n));
        const state = conflict ? '冲突' : absent ? '缺失' : l.resolved ? '已核对' : '待核对';
        return { order: o, line: l, i, state };
      })
      .filter((m) => m.line.note || m.state === '缺失'),
  );
}
