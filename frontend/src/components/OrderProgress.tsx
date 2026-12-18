import type { Order } from '../types';
import { workflowInfo } from '../utils/workflow';

export function OrderProgress({ order }: { order: Order }) {
  const w = workflowInfo(order);
  return (
    <div className="flow-wrap">
      <div className="flow-strip" aria-label="订单进度">
        {w.labels.map((label, idx) => (
          <span key={label} className={idx < w.activeIndex ? 'past' : idx === w.activeIndex ? 'active' : ''}>
            {label}
          </span>
        ))}
      </div>
      <div className="s">
        {[order.serial, order.original?.[0]?.用餐对象, w.status, w.info].filter(Boolean).join('　')}
      </div>
    </div>
  );
}
