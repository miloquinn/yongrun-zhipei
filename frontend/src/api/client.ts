import type { AnalyticsData, OpsData, Order, OrderCheck, Product, ReconcileResult, Staff } from '../types';

let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

export async function apiRequest<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, init);
  if (res.status === 401 && onUnauthorized) {
    onUnauthorized();
    throw new Error('登录已过期，请重新登录');
  }
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(typeof body?.detail === 'string' ? body.detail : '请求失败，请检查输入');
    }
    return body as T;
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || '请求失败');
  }
  return res as unknown as T;
}

export function apiJson<T = unknown>(path: string, body?: unknown, method = body !== undefined ? 'POST' : 'GET'): Promise<T> {
  return apiRequest<T>(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

export const accountsApi = {
  setupStatus: () => apiJson<{ required: boolean }>('/api/setup'),
  setup: (v: { username: string; name: string; password: string }) => apiJson('/api/setup', v),
  login: (v: { username: string; password: string }) => apiJson('/api/login', v),
  logout: () => apiJson('/api/logout', {}),
  me: () => apiJson<Staff>('/api/me'),
  staff: () => apiJson<Staff[]>('/api/staff'),
  saveStaff: (v: Record<string, unknown>, id?: number) => apiJson(id ? `/api/staff/${id}` : '/api/staff', v, id ? 'PATCH' : 'POST'),
  password: (v: { old: string; password: string }) => apiJson('/api/password', v),
  assign: (ids: string[], assignee: number) => apiJson('/api/assign', { ids, assignee }),
};

export const ordersApi = {
  list: () => apiJson<Order[]>('/api/orders'),
  checks: () => apiJson<Record<string, OrderCheck>>('/api/checks'),
  save: (order: Order) => apiJson<Order>('/api/orders', order),
  approvePrices: (order: Order, review: string) => apiJson<Order>('/api/orders?price_review=' + encodeURIComponent(review), order),
  reconcile: (order: Order) => apiJson<ReconcileResult>('/api/reconcile', order),
  review: (order: Order) => apiJson<Array<{ index: number; choices: Product[]; pick: number; reason: string; level: string; ai?: boolean }>>('/api/review', order),
  parse: (text: string, model = '') => apiJson('/api/parse', { text, model }),
  vision: async (file: Blob, model: string) => {
    const form = new FormData();
    form.append('file', file, 'order.jpg');
    return apiRequest<{ groups: Array<{ date: string; lines: Order['lines'] }>; crossed: string[] }>(
      `/api/vision?approved=true&model=${encodeURIComponent(model)}`,
      { method: 'POST', body: form },
    );
  },
  voiceTranscribe: async (file: Blob, filename = 'recording.webm') => {
    const form = new FormData();
    form.append('file', file, filename);
    return apiRequest<{ text: string; duration: number }>('/api/voice', { method: 'POST', body: form });
  },
  voiceParse: (text: string, model = 'glm-5.3-flashx') =>
    apiJson<{ customer: string; date: string; lines: Order['lines'] }>('/api/voice/parse', { text, model }),
  importExcel: async (file: File, chosen?: Order[]) => {
    const form = new FormData();
    form.append('file', file);
    if (chosen) form.append('selection', JSON.stringify(chosen));
    return apiRequest(chosen ? '/api/import/confirm' : '/api/import/preview', { method: 'POST', body: form });
  },
  searchProducts: (q: string, ai = false) =>
    apiJson<Product[]>(`/api/products?q=${encodeURIComponent(q)}${ai ? '&ai=true' : ''}`),
  getProduct: (code: string) => apiJson<Product>(`/api/products/${encodeURIComponent(code)}`),
  workbook: (orders: Order[]) => apiRequest<Response>('/api/workbook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ orders }),
  }),
};

export const opsApi = {
  get: (day = '') => apiJson<OpsData>(`/api/ops${day ? `?day=${encodeURIComponent(day)}` : ''}`),
  saveCrew: (body: { date: string; point: string; slot: string; crew: number }) => apiJson('/api/crew', body),
  savePork: (body: Record<string, unknown>) => apiJson('/api/pork', body),
  savePorkStandard: (body: Record<string, unknown>) => apiJson('/api/pork-standard', body),
};

export const fulfilApi = {
  demand: (day: string) => apiJson(`/api/demand?day=${encodeURIComponent(day)}`),
  supply: (body: Record<string, unknown>) => apiJson('/api/supply', body),
  balance: (body: Record<string, unknown>) => apiJson('/api/balance', body),
  dispatch: (body: Record<string, unknown>) => apiJson<Order>('/api/dispatch', body),
  followups: () => apiJson<Array<{ id: string; customer: string; item: string; owner: string; overdue: number; escalated?: boolean }>>('/api/followups'),
  service: (body: { id: string; version: number; action: string; text: string }) => apiJson<Order>('/api/service', body),
};

export const directoryApi = {
  browse: (params: Record<string, string | number | boolean>) => {
    const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
    return apiJson(`/api/directory?${qs.toString()}`);
  },
  save: (item: Record<string, unknown>) => apiJson<Product>('/api/directory', item),
  disable: (revisions: Record<string, string>) => apiJson('/api/directory/disable', { revisions }),
  restore: (revisions: Record<string, string>) => apiJson('/api/directory/restore', { revisions }),
  importFile: async (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return apiRequest<{ total: number; active: number }>('/api/directory/import', { method: 'POST', body: form });
  },
  exportUrl: '/api/directory/export',
};

export const menuApi = {
  importFile: async (file: File, ai = false) => {
    const form = new FormData();
    form.append('file', file);
    return apiRequest(`/api/menu/import?ai=${ai ? 'true' : 'false'}&approved=true`, { method: 'POST', body: form });
  },
  prices: (names: string[]) => apiJson<Record<string, number | null>>('/api/menu/prices', names),
};

export const chatApi = {
  search: (q: string, before = 0) => apiJson<{ items: Array<{ id: string; seq: number; latest: number; time: number; title: string; snippet: string }>; more: boolean }>('/api/chat/search', { q, before }),
  read: (id: string, before = 0) => apiJson(`/api/chat/${id}?before=${before}`),
  version: (id: string) => apiJson<{ version: string }>(`/api/chat/${id}/version`),
  ask: (body: { id: string; question: string; after: number; thinking?: 'fast' | 'standard' | 'deep' }) => apiJson('/api/chat/ask', body),
  remove: (id: string, after: number) => apiJson(`/api/chat/${id}?after=${after}`, undefined, 'DELETE'),
};

export const analyticsApi = {
  get: (scope: 'confirmed' | 'active' = 'active') =>
    apiJson<AnalyticsData>(`/api/analytics?scope=${encodeURIComponent(scope)}`),
};
