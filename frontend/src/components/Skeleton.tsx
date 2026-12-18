export function TableSkeletonRows({ cols = 6, rows = 6 }: { cols?: number; rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }).map((_, r) => (
        <tr key={r} className="skel-row" style={{ animationDelay: `${r * 40}ms` }}>
          {Array.from({ length: cols }).map((__, c) => (
            <td key={c}>
              <span
                className="skel-bar"
                style={{
                  width: c === 0 ? '68%' : c === cols - 1 ? '48%' : `${52 + ((r * 19 + c * 23) % 34)}%`,
                  height: c === 0 ? 14 : 12,
                }}
              />
              {c === 1 && (
                <span
                  className="skel-bar"
                  style={{ display: 'block', width: '42%', height: 10, marginTop: 6, opacity: 0.7 }}
                />
              )}
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

export function PageSkeleton() {
  return (
    <div className="oa-skel-page" aria-busy="true" aria-label="页面加载中">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div style={{ display: 'grid', gap: 8 }}>
          <span className="skel-bar" style={{ width: 132, height: 24, borderRadius: 8 }} />
          <span className="skel-bar" style={{ width: 240, height: 13, opacity: 0.75 }} />
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <span className="skel-box" style={{ width: 92, height: 36, borderRadius: 8 }} />
          <span className="skel-box" style={{ width: 108, height: 36, borderRadius: 8 }} />
        </div>
      </div>

      <div className="oa-skel-kpis">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="oa-skel-kpi" style={{ animationDelay: `${i * 45}ms` }}>
            <span className="skel-bar" style={{ width: '46%', height: 12 }} />
            <span className="skel-bar" style={{ width: '38%', height: 26, borderRadius: 8 }} />
          </div>
        ))}
      </div>

      <div className="pn" style={{ padding: 18, display: 'grid', gap: 14 }}>
        <div style={{ display: 'flex', gap: 10 }}>
          <span className="skel-box" style={{ width: 220, height: 34, borderRadius: 8 }} />
          <span className="skel-box" style={{ width: 110, height: 34, borderRadius: 8 }} />
          <span className="skel-box" style={{ width: 110, height: 34, borderRadius: 8 }} />
        </div>
        <div style={{ display: 'grid', gap: 12, paddingTop: 4 }}>
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr 0.8fr 0.8fr 0.6fr', gap: 16, alignItems: 'center' }}>
              <span className="skel-bar" style={{ width: `${64 + (i % 3) * 10}%`, height: 14 }} />
              <span className="skel-bar" style={{ width: '70%', height: 13 }} />
              <span className="skel-bar" style={{ width: '55%', height: 13 }} />
              <span className="skel-bar" style={{ width: '62%', height: 20, borderRadius: 999 }} />
              <span className="skel-bar" style={{ width: '72%', height: 26, borderRadius: 7 }} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function ShellBootSkeleton() {
  return (
    <div className="oa-shell" aria-busy="true" aria-label="正在连接工作台">
      <header className="oa-topbar">
        <span className="skel-box" style={{ width: 28, height: 28, borderRadius: 8 }} />
        <span className="skel-bar" style={{ width: 84, height: 16 }} />
        <span className="skel-box" style={{ width: 260, height: 34, borderRadius: 10, marginLeft: 'auto' }} />
        <span className="skel-box" style={{ width: 96, height: 34, borderRadius: 999 }} />
      </header>
      <div className="oa-body">
        <aside className="oa-side">
          {Array.from({ length: 3 }).map((_, g) => (
            <div key={g} className="oa-side-group" style={{ gap: 6 }}>
              <span className="skel-bar" style={{ width: 52, height: 11, margin: '4px 10px' }} />
              {Array.from({ length: 4 }).map((__, i) => (
                <span key={i} className="skel-box" style={{ width: '100%', height: 34, borderRadius: 9 }} />
              ))}
            </div>
          ))}
        </aside>
        <main className="oa-main">
          <div className="oa-route-view">
            <PageSkeleton />
          </div>
        </main>
      </div>
    </div>
  );
}
