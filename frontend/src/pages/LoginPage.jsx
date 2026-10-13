import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { loginUser } from '../services/authService';

const ROLE_HOME = { ROLE_ADMIN: '/connections', ROLE_EDITOR: '/chat', ROLE_VIEWER: '/dashboard' };

export default function LoginPage() {
  const [form, setForm] = useState({ email: '', password: '' });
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
      const { data } = await loginUser(form);
      login(data.user, data.token);
      navigate(ROLE_HOME[data.user.role] || '/dashboard');
    } catch (err) {
      setError(err.response?.data?.error || 'Login failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-dark-950 px-4">
      {/* Background Glow */}
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 w-[600px] h-[600px]
                      bg-primary-600/10 rounded-full blur-[120px] pointer-events-none" />

      <div className="w-full max-w-md animate-fade-in relative">
        {/* Header */}
        <div className="text-center mb-8">
          <h1 className="text-3xl font-bold gradient-text mb-2">Welcome Back</h1>
          <p className="text-dark-400">Sign in to your DataSphere account</p>
        </div>

        {/* Form Card */}
        <div className="glass rounded-2xl p-8 animate-pulse-glow">
          <form onSubmit={handleSubmit} className="space-y-5">
            {error && (
              <div className="bg-red-500/10 border border-red-500/30 text-red-400
                             text-sm rounded-xl px-4 py-3 animate-fade-in">
                {error}
              </div>
            )}

            <div>
              <label className="block text-sm font-medium text-dark-300 mb-2">Email</label>
              <input type="email" name="email" value={form.email}
                     onChange={handleChange} required
                     className="w-full bg-dark-800/80 border border-dark-600 rounded-xl
                                px-4 py-3 text-dark-100 placeholder-dark-500
                                focus:border-primary-500 focus:ring-2 focus:ring-primary-500/20
                                transition-all duration-200"
                     placeholder="you@example.com" />
            </div>

            <div>
              <label className="block text-sm font-medium text-dark-300 mb-2">Password</label>
              <input type="password" name="password" value={form.password}
                     onChange={handleChange} required
                     className="w-full bg-dark-800/80 border border-dark-600 rounded-xl
                                px-4 py-3 text-dark-100 placeholder-dark-500
                                focus:border-primary-500 focus:ring-2 focus:ring-primary-500/20
                                transition-all duration-200"
                     placeholder="Enter your password" />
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

          <p className="text-center text-sm text-dark-400 mt-6">
            Don't have an account?{' '}
            <Link to="/register" className="text-primary-400 hover:text-primary-300
                                           font-medium transition-colors">
              Create Account
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
