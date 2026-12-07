import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import AuthFrame from '../components/shared/AuthFrame';
import { useAuth, homePathFor } from '../context/AuthContext';
import api, { errorMessage } from '../services/api';

export default function GoogleCallbackPage() {
  const [params] = useSearchParams();
  const { login, user } = useAuth();
  const navigate = useNavigate();
  const started = useRef(false);
  const [error, setError] = useState('');
  const [linked, setLinked] = useState(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const code = params.get('code');
    const state = params.get('state');
    window.history.replaceState(window.history.state, '', window.location.pathname);
    if (!code || !state) {
      setError('Google sign-in was cancelled or could not be completed.');
      return;
    }
    api.post(`/auth/google/${state.startsWith('link.') ? 'link/' : ''}finish`, { code, state })
      .then(({ data }) => {
        if (data.linked) {
          setLinked(true);
          return;
        }
        login(data.user, data.token, data.remember);
        navigate(homePathFor(data.user.role), { replace: true });
      })
      .catch(err => setError(errorMessage(err, 'Google sign-in could not be completed.')));
  }, [params, login, navigate]);

  return <AuthFrame><div className="auth-card space-y-4">
    <h1 className="text-xl font-semibold">Google sign-in</h1>
    {error ? <p role="alert" className="text-red-400">{error}</p>
      : <p role="status">{linked ? 'Google is linked. You can use it the next time you sign in.' : 'Completing Google sign-in…'}</p>}
    {(error || linked) && <Link to={user ? homePathFor(user.role) : '/login'} className="btn-secondary">
      {user ? 'Back to workspace' : 'Back to sign in'}
    </Link>}
  </div></AuthFrame>;
}
