const grams: Record<string,number> = {克:1, g:1, 斤:500, 公斤:1000, 千克:1000, kg:1000};
const packs = new Set('袋包盒箱瓶桶罐件板份杯');

// Only a declared single net weight is safe. Never infer from approximate or multipack text.
function mass(unit: string, spec: string) {
  if (Object.hasOwn(grams, unit)) return grams[unit];
  if (!packs.has(unit)) return null;
  const m = /^(?:净含量:?\s*)?(\d+(?:\.\d+)?)\s*(千克|公斤|克|kg|g|斤)(?:\s*\/\s*(.))?$/.exec(spec.normalize('NFKC').trim().toLowerCase());
  return m && (!m[3] || m[3] === unit) ? Number(m[1]) * grams[m[2]] : null;
}

export function conversion(from: string, source: string, to: string, target: string, qty: number) {
  from = from.trim().toLowerCase();
  to = to.trim().toLowerCase();
  const a = mass(from, source), b = mass(to, target);
  const different = from !== to || Boolean(packs.has(from) && source &&
    (a && b ? a !== b : source.replace(/\.0+(?=\D|$)/g,'') !== target));
  if (!different) return {different, factor:1};
  if (!a || !b || !(qty > 0)) return {different, factor:null};
  const factor = Number((a / b).toFixed(12));
  const count = Number((qty * factor).toFixed(8));
  if (!Number.isFinite(count) || count <= 0 || (packs.has(to) && !Number.isInteger(count)) ||
      Math.abs(count * b - qty * a) > 1e-6) return {different, factor:null};
  return {different, factor};
}
