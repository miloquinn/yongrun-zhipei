// node test_pork.cjs — verify half-head carcass calculations, NaN guard, and spike risk warnings.
const assert = require("node:assert/strict");
const { analyzePork, halfStep, purchaseOptions, fmtYuan } = require("./frontend/src/utils/porkMath.ts");
const plans = purchaseOptions([{rate:14, price:17.8, need:40}, {rate:81, price:12}], 11.8, 2);
assert.deepEqual(plans.map(option => option.total), [3776, 2201.28, 712]);
assert.equal(plans[0].plan.totalSurplus, 264);
assert.equal(fmtYuan(purchaseOptions([{price:14.2, need:0.375, rate:10}],11.8,0).at(-1).total), "¥5.33");
assert.equal(purchaseOptions([{price:0, need:1, rate:10}],11.8,0).at(-1).total, null);

const RATES = [
  ["前腿", 16.5], ["小排", 6.25], ["大排", 8.75], ["汤骨", 8.75],
  ["后腿", 22], ["五花肉", 14], ["籽排", 3.75], ["扇子骨", 1.25],
  ["精肉", 4], ["小里脊", 1.25], ["肥肉", 3], ["猪爪", 2.5], ["碎肉", 3],
];

function planFor(demand) {
  const cuts = RATES.map(([name, rate]) => ({
    name, rate, price: 15, factor: 1, need: demand(name, rate), stock: 0, arrival: 0,
  }));
  const { full } = analyzePork(cuts, 0, 11.8);
  return analyzePork(cuts, full, 11.8);
}

assert.equal(halfStep(NaN), 0);
assert.equal(planFor(name => name === "小排" ? 5 : 0).heads, 0.5);

// 2. Half-head granularity & low-risk balanced order (1 whole pig proportional demand)
const balanced = planFor((name, rate) => 1.6 * rate);
assert.equal(balanced.heads, 1);
assert.equal(balanced.totalShort, 0);
assert.ok(Math.abs(balanced.totalSurplus) < 1e-9);
assert.equal(balanced.risk.level, "low");

// 3. Single extreme cut spike (80 jin 小排 -> 8 heads, small 前腿/后腿) -> high risk warning
const spike = planFor(name => name === "小排" ? 80 : name === "前腿" ? 16 : 0);
assert.equal(spike.heads, 8);
assert.equal(spike.bottleneck.cut.name, "小排");
assert.equal(spike.singleSpike, true);
assert.equal(spike.risk.level, "high");
assert.ok(spike.risk.title.includes("小排"));
assert.equal(spike.balanced, 1);

assert.equal(plans.find(option => option.lowest).plan.heads, 0);
assert.equal(purchaseOptions([{price:0,need:5,rate:15}],12,0).some(option=>option.lowest),false);
for (let trial = 1; trial <= 1000; trial++) {
  const cuts = RATES.map(([,rate],index) => ({
    rate, price: 8 + (trial * 13 + index * 17) % 28,
    need: (trial * (index+3) + index * 7) % 80, stock: index % 5, arrival: trial % 6,
  }));
  const whole = 8 + trial % 10;
  const best = purchaseOptions(cuts, whole, 0).find(option => option.lowest);
  assert.ok(best);
  const cost = heads => 160 * whole * heads + cuts.reduce((acc,cut) =>
    acc + Math.max(0, cut.need - cut.stock - cut.arrival - heads * 1.6 * cut.rate) * cut.price, 0);
  const limit = Math.max(...cuts.map(cut => Math.ceil(cut.need / (0.8 * cut.rate))));
  const expected = Math.min(...Array.from({length:limit+1},(_,index) => cost(index/2)));
  assert.ok(Math.abs(cost(best.plan.heads)-expected)<1e-7, 'trial ' + trial);
}
console.log("pork planner checks passed: 1000 half-head comparisons");
const cents = purchaseOptions([{price:14.2, need:0.375, rate:10}],11.8,0);
assert.equal((cents[0].total - cents.at(-1).total).toFixed(2), '938.67');
assert.equal(purchaseOptions([{price:10,need:5,rate:0},{price:11,need:5,rate:10}],12,0)[0].plan.totalShort, 5);
const capped = purchaseOptions([{price:10,need:161,rate:0.001}],12,100001);
assert.equal(capped[0].plan.heads,100000);
assert.equal(capped[0].plan.totalShort,1);
