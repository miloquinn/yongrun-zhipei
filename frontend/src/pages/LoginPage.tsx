import React, { useState } from 'react';
import { accountsApi } from '../api/client';
import { useApp } from '../context/AppContext';

export function LoginPage() {
  const { setupRequired, reload } = useApp();
  const [username, setUsername] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      if (setupRequired) {
        await accountsApi.setup({ username, name, password });
      }
      await accountsApi.login({ username, password });
      await reload();
    } catch (ex) {
      setErr((ex as Error).message || '登录失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-wrap">
      <form className="auth-card" onSubmit={submit}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <img src="/order-logo.png" alt="订单助手" style={{ width: 34, height: 34, borderRadius: 8 }} />
          <div>
            <h1 style={{ fontSize: 19, fontWeight: 700 }}>订单助手</h1>
            <p style={{ fontSize: 13, color: 'var(--s)' }}>{setupRequired ? '首次使用，请创建管理员账号' : '使用员工账号登录工作台'}</p>
          </div>
        </div>
        <label style={{ display: 'grid', gap: 5, fontSize: 13, color: 'var(--t)' }}>
          工号
          <input
            className="in"
            name="username"
            autoComplete="username"
            required
            maxLength={36}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="字母、数字或 . _ -"
          />
        </label>
        {setupRequired && (
          <label style={{ display: 'grid', gap: 5, fontSize: 13, color: 'var(--t)' }}>
            姓名
            <input className="in" name="name" required maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <label style={{ display: 'grid', gap: 5, fontSize: 13, color: 'var(--t)' }}>
          密码
          <input
            type="password"
            className="in"
            name="password"
            autoComplete={setupRequired ? 'new-password' : 'current-password'}
            required
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="至少 6 位"
          />
        </label>
        {err && (
          <div role="alert" style={{ color: 'var(--danger)', fontSize: 13 }}>
            {err}
          </div>
        )}
        <button type="submit" className="btn pri" disabled={busy}>
          {busy ? '正在进入…' : setupRequired ? '创建并登录' : '登录'}
        </button>
      </form>
    </div>
  );
}
