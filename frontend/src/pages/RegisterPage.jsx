import { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { registerUser } from '../services/authService';
import api from '../services/api';

const ROLE_HOME = { ROLE_ADMIN: '/connections', ROLE_EDITOR: '/chat', ROLE_VIEWER: '/dashboard' };

const ROLE_INFO = {
  ROLE_ADMIN: {
    label: 'Administrator',
    desc: 'Full access — you are the first user and will be the workspace owner.',
    color: 'text-amber-400 bg-amber-500/10 border-amber-500/20',
    icon: '👑',
  },
  ROLE_VIEWER: {
    label: 'Viewer',
    desc: 'Read-only access by default. Your Administrator can upgrade your role.',
    color: 'text-dark-300 bg-dark-700/50 border-dark-600',
    icon: '👤',
  },
};

export default function RegisterPage() {
  const [form, setForm]         = useState({ name: '', email: '', password: '' });
  const [error, setError]       = useState('');
  const [loading, setLoading]   = useState(false);
  const [isFirst, setIsFirst]   = useState(null);   // null = checking, true/false = result
  const { login }  = useAuth();
  const navigate   = useNavigate();

  // Check whether any user exists yet (determines role assignment preview)
  useEffect(() => {
    api.get('/auth/user-count')
      .then(({ data }) => setIsFirst(data.count === 0))
      .catch(() => setIsFirst(false));  // Fallback: assume not first
  }, []);

  const handleChange = (e) => setForm({ ...form, [e.target.name]: e.target.value });

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const { data } = await registerUser(form);
      login(data.user, data.token);
      navigate(ROLE_HOME[data.user.role] || '/dashboard');
    } catch (err) {
      setError(err.response?.data?.error || 'Registration failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const previewRole = isFirst === true ? 'ROLE_ADMIN' : 'ROLE_VIEWER';
  const info        = ROLE_INFO[previewRole];

  return (
    <div className="min-h-screen flex items-center justify-center bg-dark-950 px-4">
      {/* Background Glow */}
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 w-[600px] h-[600px]
                      bg-primary-600/10 rounded-full blur-[120px] pointer-events-none" />

      <div className="w-full max-w-md animate-fade-in relative">
        {/* Header */}
        <div className="text-center mb-8">
          <h1 className="text-3xl font-bold gradient-text mb-2">DataSphere AI</h1>
          <p className="text-dark-400">Create your account to get started</p>
        </div>

        {/* Form Card */}
        <div className="glass rounded-2xl p-8 animate-pulse-glow space-y-5">
          {error && (
            <div className="bg-red-500/10 border border-red-500/30 text-red-400
                           text-sm rounded-xl px-4 py-3 animate-fade-in">
              {error}
            </div>
          )}

          {/* Role assignment preview */}
          {isFirst !== null && (
            <div className={`rounded-xl px-4 py-3 border text-sm ${info.color} animate-fade-in`}>
              <div className="flex items-center gap-2 font-semibold mb-0.5">
                <span>{info.icon}</span>
                <span>You will be assigned: {info.label}</span>
              </div>
              <p className="text-xs opacity-80">{info.desc}</p>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-5">
            <div>
              <label className="block text-sm font-medium text-dark-300 mb-2">Full Name</label>
              <input type="text" name="name" value={form.name}
                     onChange={handleChange} required
                     className="w-full bg-dark-800/80 border border-dark-600 rounded-xl
                                px-4 py-3 text-dark-100 placeholder-dark-500
                                focus:border-primary-500 focus:ring-2 focus:ring-primary-500/20
                                transition-all duration-200"
                     placeholder="Enter your full name" />
            </div>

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
                     onChange={handleChange} required minLength={8}
                     className="w-full bg-dark-800/80 border border-dark-600 rounded-xl
                                px-4 py-3 text-dark-100 placeholder-dark-500
                                focus:border-primary-500 focus:ring-2 focus:ring-primary-500/20
                                transition-all duration-200"
                     placeholder="Minimum 8 characters" />
            </div>

            <button type="submit" disabled={loading}
                    className="w-full btn-primary py-3 text-base disabled:opacity-50
                               disabled:cursor-not-allowed">
              {loading ? (
                <span className="flex items-center justify-center gap-2">
                  <span className="w-4 h-4 border-2 border-white/30 border-t-white
                                   rounded-full animate-spin" />
                  Creating Account...
                </span>
              ) : 'Create Account'}
            </button>
          </form>

          {/* Role legend */}
          <div className="border-t border-dark-700/50 pt-4 space-y-2">
            <p className="text-xs text-dark-500 font-medium uppercase tracking-wider">Role Access Overview</p>
            {[
              { role: 'Administrator', icon: '👑', desc: 'Full access — connections, users, AI queries' },
              { role: 'Editor',        icon: '✏️',  desc: 'Run AI queries, view schemas and reports' },
              { role: 'Viewer',        icon: '👁️',  desc: 'View dashboards and AI-generated summaries' },
            ].map(r => (
              <div key={r.role} className="flex items-start gap-2 text-xs text-dark-400">
                <span>{r.icon}</span>
                <span><span className="text-dark-300 font-medium">{r.role}:</span> {r.desc}</span>
              </div>
            ))}
          </div>

          <p className="text-center text-sm text-dark-400">
            Already have an account?{' '}
            <Link to="/login" className="text-primary-400 hover:text-primary-300
                                        font-medium transition-colors">
              Sign In
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
