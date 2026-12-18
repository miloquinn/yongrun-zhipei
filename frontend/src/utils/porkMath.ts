import type { PorkCut } from '../types';

export const CARCASS_JIN = 160;
export const fmtNum = (n: number) => String(Math.round(n * 1000) / 1000);
export const fmtYuan = (v: number) => '¥' + (Number(v) || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MAX_HEADS = 100000;
const yuan = (n: number) => Math.round(Number((n * 100).toPrecision(14))) / 100;
export const halfStep = (n: number) => Math.min(MAX_HEADS, Math.max(0, Math.round((Number(n) || 0) * 2) / 2));

export function purchaseOptions(cuts: PorkCut[], whole: number, current: number) {
  const {full, balanced, rows, totalGap} = analyzePork(cuts, current, whole);
  const comparable = totalGap > 0 && full > 0 && Number.isFinite(whole) && whole > 0 &&
    rows.every(row => !row.gap || (Number.isFinite(row.cut.price) && row.cut.price > 0));
  // 分段线性成本的最小值落在边界或各部位缺口归零点相邻的半头档位。
  const points = new Set([0, full]);
  for (const row of rows) {
    if (row.neededHeads && row.neededHeads <= full) {
      points.add(row.neededHeads);
      points.add(Math.max(0, row.neededHeads - 0.5));
    }
  }
  const cost = (count: number) => rows.reduce((sum,row) =>
    row.gap ? sum + Math.max(0,row.gap - count * row.perHead) * row.cut.price : sum, count * CARCASS_JIN * whole);
  const best = comparable ? [...points].sort((left,right) => {
    const diff = cost(left) - cost(right);
    return Math.abs(diff) < 1e-8 ? left - right : diff;
  })[0] : null;
  const mix = balanced > 0 && balanced < full ? balanced : halfStep(full / 2);
  return [...new Set([full, mix, best ?? 0, 0, halfStep(current)])].sort((left, right) => right - left).map(count => {
    const plan = analyzePork(cuts, count, whole);
    const needs = plan.rows.filter(row => row.short > 0);
    const quoted = needs.every(row => row.cut.price > 0 && Number.isFinite(row.cut.price));
    const extraCost = quoted ? yuan(needs.reduce((sum,row) => sum + row.short * row.cut.price, 0)) : null;
    const total = extraCost === null || (count && !(whole > 0)) ? null : yuan(plan.base + extraCost);
    return {plan, extraCost, total, lowest: count === best};
  });
}

export interface CutCalcRow {
  cut: PorkCut;
  need: number;
  gap: number;
  perHead: number;
  neededHeads: number | null;
  out: number;
  extra: number;
  short: number;
}

export interface PorkAnalysis {
  heads: number;
  rows: CutCalcRow[];
  totalNeed: number;
  totalGap: number;
  totalOut: number;
  totalShort: number;
  totalSurplus: number;
  full: number;
  balanced: number;
  bottleneck: CutCalcRow | null;
  utilRate: number;
  surplusRate: number;
  base: number;
  singleSpike: boolean;
  risk: {
    level: 'none' | 'low' | 'medium' | 'high';
    badge: string;
    title: string;
  };
}

export function analyzePork(cuts: PorkCut[], headsInput: number, wholePrice: number): PorkAnalysis {
  const heads = halfStep(headsInput);
  const rows: CutCalcRow[] = cuts.map((cut) => {
    const need = cut.need || 0;
    const st = cut.stock || 0;
    const ar = cut.arrival || 0;
    const gap = Math.max(0, need - st - ar);
    const perHead = (CARCASS_JIN * (cut.rate || 0)) / 100;
    const neededHeads = gap > 0 ? (perHead > 0 ? Math.ceil(((gap / perHead) - 1e-9) * 2) / 2 : null) : 0;
    const out = perHead * heads;
    const diff = st + ar + out - need;
    return {
      cut,
      need,
      gap,
      perHead,
      neededHeads,
      out,
      extra: Math.max(0, out - gap),
      short: Math.max(0, Math.round(-diff * 10000) / 10000),
    };
  });

  const sum = (f: (r: CutCalcRow) => number) => rows.reduce((acc, r) => acc + f(r), 0);
  const totalNeed = sum((r) => r.need);
  const totalGap = sum((r) => r.gap);
  const totalOut = sum((r) => r.out);
  const totalShort = sum((r) => r.short);
  const totalSurplus = sum((r) => r.extra);

  const needCuts = rows.filter((r) => r.gap > 0 && r.neededHeads != null).sort((a, b) => (b.neededHeads || 0) - (a.neededHeads || 0));
  const full = Math.min(MAX_HEADS, needCuts[0]?.neededHeads || 0);
  const bottleneck = needCuts[0] || null;
  const secondHd = Math.min(MAX_HEADS, needCuts[1]?.neededHeads || 0);
  const balanced = needCuts[1] ? secondHd : full <= 1 ? full : 0;

  const usedOut = Math.max(0, totalOut - totalSurplus);
  const utilRate = totalOut > 0 ? usedOut / totalOut : 0;
  const surplusRate = totalOut > 0 ? totalSurplus / totalOut : 0;
  const base = yuan(heads * CARCASS_JIN * (wholePrice || 0));

  const singleSpike = Boolean(
    bottleneck &&
      heads >= 2 &&
      (bottleneck.neededHeads || 0) >= 2 &&
      heads > secondHd &&
      ((bottleneck.neededHeads || 0) - secondHd >= 2 || (secondHd > 0 ? (bottleneck.neededHeads || 0) / secondHd >= 2 : (bottleneck.neededHeads || 0) >= 2)),
  );

  let risk: PorkAnalysis['risk'];
  if (!totalNeed) {
    risk = { level: 'none', badge: '暂无需求', title: '当天无猪肉需求' };
  } else if (totalGap <= 1e-6 && heads === 0) {
    risk = { level: 'none', badge: '库存足够', title: '无需采购' };
  } else if (heads === 0) {
    risk = { level: 'medium', badge: '需单采', title: `需按部位另购 ${fmtNum(totalGap)} 斤，请核实供应` };
  } else if (surplusRate >= 0.55 || singleSpike) {
    risk = {
      level: 'high',
      badge: '浪费预警',
      title: singleSpike
        ? `仅「${bottleneck!.cut.name}」拉高至 ${fmtNum(heads)} 头，其余部位多出 ${fmtNum(totalSurplus)} 斤`
        : `多出 ${fmtNum(totalSurplus)} 斤（富余 ${Math.round(surplusRate * 100)}%）`,
    };
  } else if (surplusRate >= 0.35 || totalShort > 1e-6) {
    risk = {
      level: 'medium',
      badge: totalShort > 1e-6 ? '仍有缺口' : '富余偏高',
      title: totalShort > 1e-6 ? `还差 ${fmtNum(totalShort)} 斤` : `多出 ${fmtNum(totalSurplus)} 斤`,
    };
  } else {
    risk = { level: 'low', badge: '配比合适', title: `有效利用 ${Math.round(utilRate * 100)}%` };
  }

  return { heads, rows, totalNeed, totalGap, totalOut, totalShort, totalSurplus, full, balanced, bottleneck, utilRate, surplusRate, base, singleSpike, risk };
}
