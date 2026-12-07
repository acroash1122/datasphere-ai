import { useState } from 'react';
import api, { errorMessage } from '../../services/api';

export default function GoogleSignIn({ remember = false, link = false }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (import.meta.env.VITE_GOOGLE_SIGN_IN !== 'true') return null;

  const start = async () => {
    setBusy(true);
    setError('');
    try {
      const { data } = await api.post(`/auth/google/${link ? 'link/' : ''}start`, { remember });
      window.location.assign(data.url);
    } catch (err) {
      setError(errorMessage(err, 'Could not start Google sign-in.'));
      setBusy(false);
    }
  };

  return <div className={link ? '' : 'mt-3'}>
    <button type="button" onClick={start} disabled={busy} className="btn-secondary w-full">
      {busy ? 'Opening Google…' : link ? 'Link Google account' : 'Continue with Google'}
    </button>
    {error && <p role="alert" className="mt-2 text-sm text-red-400">{error}</p>}
  </div>;
}
