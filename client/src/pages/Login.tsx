import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError } from '../api';
import { useStore } from '../store';
import { Field } from '../components';

export function LoginPage() {
  const { login, theme, toggleTheme } = useStore();
  const navigate = useNavigate();
  const [email, setEmail] = useState('boss@acme.test');
  const [password, setPassword] = useState('DemoPass123');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await login(email, password);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sign-in failed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap">
      <div className="login-card">
        <div className="panel">
          <div className="panel-body">
            <div className="login-title">
              <span className="brand-mark" aria-hidden="true">A</span>
              <h1>ATLAS</h1>
              <div className="text-muted small">Infrastructure &amp; field operations</div>
            </div>
            <form onSubmit={onSubmit} className="flex col" noValidate>
              <Field label="Email">
                <input className="input" type="email" value={email} autoComplete="username"
                  onChange={(e) => setEmail(e.target.value)} required aria-required="true" />
              </Field>
              <Field label="Password">
                <input className="input" type="password" value={password} autoComplete="current-password"
                  onChange={(e) => setPassword(e.target.value)} required aria-required="true" />
              </Field>
              {error && <div className="pill breach" role="alert">{error}</div>}
              <button className="btn primary" type="submit" disabled={busy}>
                {busy ? 'Signing in…' : 'Sign in'}
              </button>
            </form>
            <div className="demo-hint" aria-label="Demo credentials">
              demo orgs: boss@acme.test · boss@globex.test<br />
              all demo users share the password DemoPass123
            </div>
            <button className="btn ghost sm" onClick={toggleTheme}>
              {theme === 'dark' ? '☀ Light theme' : '☾ Dark theme'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}