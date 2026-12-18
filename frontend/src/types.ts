export interface Staff {
  id: number;
  username: string;
  name: string;
  role: 'admin' | 'staff';
  active: boolean;
}

export interface LineCharge {
  price?: string;
  factor?: string;
  why?: string;
  useSubtotal?: boolean;
  checked?: string;
  basis?: string;
}

export interface OrderLine {
  code: string;
  name: string;
  spec: string;
  qty: number;
  unit: string;
  note: string;
  raw: string;
  resolved: boolean;
  doubt?: string;
  charge?: LineCharge | null;
}

export interface TransferTask {
  item: string;
  needed: number;
  received: number;
  location: string;
  owner: string;
  state: '调货中' | '待跟进' | '待配送' | '配送中' | '已签收' | '已取消';
  arrived: string;
  remind: string;
  note: string;
  deferred?: number | null;
}

export interface DispatchEvent {
  action: string;
  at: string;
  actor: string;
  note: string;
  actual?: number[];
  receiver?: string;
  receipt?: string;
}

export interface DeliveryInfo {
  state: '待排班' | '待备货' | '配送中' | '异常待跟进' | '待再配送' | '已签收';
  driver?: string;
  loader?: number;
  crew?: number;
  issued?: boolean;
  accepted: number[];
  history: DispatchEvent[];
  returnDate?: string;
  firstDate?: string;
  firstSigned?: string;
  second?: boolean;
  signed?: string;
  receiver?: string;
  receipt?: string;
}

export interface ServiceEvent {
  at: string;
  actor: string;
  action: string;
  text: string;
}

export interface ServiceFlow {
  state: '待处理' | '处理中' | '已结案';
  owner?: string;
  events: ServiceEvent[];
}

export interface Order {
  id: string;
  version: number;
  customer: string;
  date: string;
  source: string;
  serial?: string;
  status: '草稿' | '待审核' | '已确认';
  assignee?: number;
  point?: string;
  overlap?: string;
  lines: OrderLine[];
  original: Record<string, string>[];
  transfer?: TransferTask | null;
  delivery?: DeliveryInfo | null;
  flow?: ServiceFlow | null;
  receipts?: Record<string, unknown>;
}

export interface CheckLine {
  ref?: string | null;
  i: number;
  level: 'block' | 'warn';
  kind: string;
  text: string;
  calculated?: string;
  diff?: string;
}

export interface OrderCheck {
  priceReview?: string;
  version: number;
  lines: CheckLine[];
  general: string[];
  warn?: boolean;
}

export interface PorkCut {
  name: string;
  rate: number;
  factor: number;
  price: number;
  need?: number;
  stock?: number;
  arrival?: number;
}

export interface UnloadingGroup {
  point: string;
  date: string;
  slot: string;
  kg: number;
  missing: number;
  needed: number;
  crew: number;
  ids: string[];
}

export interface OpsData {
  day: string;
  unloading: UnloadingGroup[];
  pork: PorkCut[];
  heads: number;
  workers: number | null;
  kgPerProcessor?: number;
  saved?: boolean;
  manual?: boolean;
  legacy?: boolean;
  whole: number;
  standard: { whole: number; pork: PorkCut[] };
  reference: { whole: number; pork: PorkCut[] };
  unmapped: number;
  issues: Array<{ customer: string; name: string; cut?: string; unit?: string; qty?: number }>;
  sources: Array<{ customer: string; name: string; cut?: string; unit?: string; qty?: number; jin?: number }>;
  confirmed: number;
  pending: number;
}

export interface Product {
  code: string;
  name: string;
  spec: string;
  unit: string;
  brand?: string;
  category?: string;
  barcode?: string;
  origin?: string;
  price_cents?: number | null;
  active?: boolean;
  revision?: string;
  recommended?: boolean;
  fields?: Record<string, string>;
}

export interface ReconcileRow {
  flags: string[];
  blocked: string[];
  ref?: string | null;
  unit?: string;
  price: string;
  calculated: string;
  diff: string;
  amount: string;
}

export interface ReconcileResult {
  consistent: boolean;
  expected: string;
  sourceSum: string;
  total: string;
  diff: string;
  rows: ReconcileRow[];
}

export interface AnalyticsTopProduct {
  key: string;
  code: string;
  name: string;
  spec: string;
  unit: string;
  category: string;
  orderCount: number;
  lineCount: number;
  totalQty: number;
  amount: number;
  customerCount: number;
  customers: Array<{ name: string; count: number; qty: number; amount: number }>;
}

export interface AnalyticsCategory {
  name: string;
  skuCount: number;
  orderCount: number;
  lineCount: number;
  amount: number;
}

export interface AnalyticsCustomerItem {
  key: string;
  code: string;
  name: string;
  spec: string;
  unit: string;
  count: number;
  totalQty: number;
  amount: number;
  notes: string[];
}

export interface AnalyticsCustomerPref {
  name: string;
  orders: number;
  confirmed: number;
  lines: number;
  amount: number;
  lastDate: string;
  topCategories: Array<{
    name: string;
    count: number;
    amount: number;
    items: AnalyticsCustomerItem[];
  }>;
}

export interface AnalyticsGraph {
  customers: Array<{ id: string; label: string; orders: number; lines: number; amount: number }>;
  categories: Array<{ id: string; label: string; count: number; skuCount: number; amount: number }>;
  products: Array<{
    id: string;
    code: string;
    label: string;
    spec: string;
    unit: string;
    category: string;
    count: number;
    orderCount: number;
    totalQty: number;
    amount: number;
  }>;
  edges: Array<{
    from: string;
    to: string;
    kind: 'cust-cat' | 'cat-prod' | 'cust-prod';
    weight: number;
    qty?: number;
    amount: number;
  }>;
}

export interface AnalyticsData {
  scope: 'confirmed' | 'active';
  summary: {
    orders: number;
    confirmed: number;
    pending: number;
    customers: number;
    skus: number;
    totalLines: number;
    totalAmount: number;
  };
  sales: {
    topProducts: AnalyticsTopProduct[];
    categories: AnalyticsCategory[];
    daily: Array<{ day: string; orders: number; lines: number; amount: number }>;
    sources: Array<{ name: string; orders: number; lines: number }>;
  };
  preferences: {
    customers: AnalyticsCustomerPref[];
    graph: AnalyticsGraph;
  };
}
