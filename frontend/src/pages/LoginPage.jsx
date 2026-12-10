import GoogleSignIn from '../components/auth/GoogleSignIn';
import AuthFrame from '../components/shared/AuthFrame';
import Icon from '../components/shared/Icon';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth, homePathFor } from '../context/AuthContext';
import { loginUser } from '../services/authService';
import { errorMessage } from '../services/api';
import PasswordInput from '../components/auth/PasswordInput';
import DismissibleAlert from '../components/shared/DismissibleAlert';

export default function LoginPage() {
  const [form, setForm] = useState({ email: '', password: '' });
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const { login } = useAuth();
  const navigate = useNavigate();

  const handleChange = (e) => setForm({ ...form, [e.target.name]: e.target.value });

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const { data } = await loginUser(remember ? { ...form, remember: true } : form);
      login(data.user, data.token, remember);
      navigate(homePathFor(data.user.role), { replace: true });
    } catch (err) {
      setError(errorMessage(err, 'Login failed. Please try again.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthFrame>

      <div className="w-full max-w-md animate-fade-in relative">
        {/* Header */}
        <header className="mb-6"><span className="brand-mark mb-5 lg:hidden"><Icon name="database" size={23} /></span>
          <h1 className="text-3xl font-semibold tracking-tight text-dark-100 mb-2">Welcome Back</h1>
          <p className="text-dark-400">Sign in to your DataSphere account</p>
        </header>

        {/* Form Card */}
        <div className="auth-card">
          <form onSubmit={handleSubmit} className="space-y-5">
            {error && (
              <DismissibleAlert resetKey={error} onClose={() => setError('')} className="bg-red-500/10 border border-red-500/30 text-red-400
                             text-sm rounded-xl px-4 py-3 animate-fade-in" id="login-error" role="alert">
                {error}
              </DismissibleAlert>
            )}

            <div>
              <label htmlFor="login-email" className="block text-sm font-medium text-dark-300 mb-2">Email</label>
              <input id="login-email" autoComplete="username" aria-describedby={error ? "login-error" : undefined} type="email" name="email" value={form.email}
                     onChange={handleChange} required
                     className="w-full bg-dark-800/80 border border-dark-600 rounded-xl
                                px-4 py-3 text-dark-100 placeholder:text-muted
                                focus:border-primary-500 focus:ring-2 focus:ring-primary-500/20
                                transition-all duration-200"
                     placeholder="you@example.com" />
            </div>

            <div>
              <label htmlFor="login-password" className="block text-sm font-medium text-dark-300 mb-2">Password</label>
              <PasswordInput id="login-password" autoComplete="current-password" aria-describedby={error ? "login-error" : undefined} name="password" value={form.password}
                     onChange={handleChange} required
                     className="w-full bg-dark-800/80 border border-dark-600 rounded-xl
                                px-4 py-3 text-dark-100 placeholder:text-muted
                                focus:border-primary-500 focus:ring-2 focus:ring-primary-500/20
                                transition-all duration-200"
                     placeholder="Enter your password" />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <label className="inline-flex items-center gap-2"><input type="checkbox" checked={remember}
                onChange={event => setRemember(event.target.checked)} /> Remember me for 7 days</label>
              <Link to="/forgot-password" className="text-primary-300 font-medium">Forgot password?</Link>
            </div>

            <button type="submit" disabled={loading}
                    className="w-full btn-primary py-3 text-base disabled:opacity-50
                               disabled:cursor-not-allowed">
              {loading ? (
                <span className="flex items-center justify-center gap-2">
                  <span className="w-4 h-4 border-2 border-white/30 border-t-white
                                   rounded-full animate-spin" />
                  Signing In...
                </span>
              ) : 'Sign In'}
            </button>
          </form>
          <GoogleSignIn remember={remember} />

          <p className="text-center text-sm text-dark-400 mt-6">
            Don't have an account?{' '}
            <Link to="/register" className="text-primary-400 hover:text-primary-300
                                           font-medium transition-colors">
              Create Account
            </Link>
          </p>
        </div>
      </div>
    </AuthFrame>
  );
}
