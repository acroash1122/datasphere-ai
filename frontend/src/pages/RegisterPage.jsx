import GoogleSignIn from '../components/auth/GoogleSignIn';
import AuthFrame from '../components/shared/AuthFrame';
import Icon from '../components/shared/Icon';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth, homePathFor } from '../context/AuthContext';
import { registerUser } from '../services/authService';
import { errorMessage } from '../services/api';
import PasswordInput from '../components/auth/PasswordInput';
import DismissibleAlert from '../components/shared/DismissibleAlert';

// Registration always creates a new workspace with the registrant as its Admin
// (API_CONTRACT §0). Team members are added by that Admin from the Users page.

export default function RegisterPage() {
  const [form, setForm]       = useState({ name: '', email: '', password: '' });
  const [error, setError]     = useState('');
  const [loading, setLoading] = useState(false);
  const { login }  = useAuth();
  const navigate   = useNavigate();

  const handleChange = (e) => setForm({ ...form, [e.target.name]: e.target.value });

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const { data } = await registerUser(form);
      login(data.user, data.token);
      navigate(homePathFor(data.user.role), { replace: true });
    } catch (err) {
      setError(errorMessage(err, 'Registration failed. Please try again.'));
    } finally {
      setLoading(false);
    }
  };

  const workspacePreview = form.name.trim() ? `${form.name.trim()}'s Workspace` : 'your own workspace';

  return (
    <AuthFrame>

      <div className="w-full max-w-md animate-fade-in relative">
        {/* Header */}
        <header className="mb-6"><span className="brand-mark mb-5 lg:hidden"><Icon name="database" size={23} /></span>
          <h1 className="text-3xl font-semibold tracking-tight text-dark-100 mb-2">DataSphere AI</h1>
          <p className="text-dark-400">Create your workspace to get started</p>
        </header>

        {/* Form Card */}
        <div className="auth-card space-y-5">
          {error && (
            <DismissibleAlert resetKey={error} onClose={() => setError('')} className="bg-red-500/10 border border-red-500/30 text-red-400
                           text-sm rounded-xl px-4 py-3 animate-fade-in" role="alert" id="registration-error">
              {error}
            </DismissibleAlert>
          )}

          {/* What registering does */}
          <div className="rounded-lg px-4 py-3 border text-sm text-dark-200 bg-dark-900 border-dark-700"
               data-testid="workspace-info">
            <div className="flex items-center gap-2 font-semibold mb-0.5">
              <Icon name="shield" size={18} />
              <span>Registering creates {workspacePreview}</span>
            </div>
            <p className="text-xs opacity-80">
              You become its Administrator. Add your team as Analysts or Viewers from the Users page
              — teammates should not register separately.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-5">
            <div>
              <label htmlFor="name" className="block text-sm font-medium text-dark-300 mb-2">Full Name</label>
              <input id="name" aria-describedby={error ? 'registration-error' : undefined} autoComplete="name" type="text" name="name" value={form.name}
                     onChange={handleChange} required
                     className="w-full bg-dark-800/80 border border-dark-600 rounded-xl
                                px-4 py-3 text-dark-100 placeholder:text-muted
                                focus:border-primary-500 focus:ring-2 focus:ring-primary-500/20
                                transition-all duration-200"
                     placeholder="Enter your full name" />
            </div>

            <div>
              <label htmlFor="email" className="block text-sm font-medium text-dark-300 mb-2">Email</label>
              <input id="email" aria-describedby={error ? 'registration-error' : undefined} autoComplete="email" type="email" name="email" value={form.email}
                     onChange={handleChange} required
                     className="w-full bg-dark-800/80 border border-dark-600 rounded-xl
                                px-4 py-3 text-dark-100 placeholder:text-muted
                                focus:border-primary-500 focus:ring-2 focus:ring-primary-500/20
                                transition-all duration-200"
                     placeholder="you@example.com" />
            </div>

            <div>
              <label htmlFor="password" className="block text-sm font-medium text-dark-300 mb-2">Password</label>
              <PasswordInput id="password" aria-describedby={error ? 'registration-error' : undefined} autoComplete="new-password" name="password" value={form.password}
                     onChange={handleChange} required minLength={8}
                     className="w-full bg-dark-800/80 border border-dark-600 rounded-xl
                                px-4 py-3 text-dark-100 placeholder:text-muted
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
                  Creating Workspace...
                </span>
              ) : 'Create Workspace'}
            </button>
          </form>
          <GoogleSignIn />

          {/* Role legend */}
          <div className="border-t border-dark-700/50 pt-4 space-y-2">
            <p className="text-xs text-muted font-medium uppercase tracking-wider">Roles in a workspace</p>
            {[
              { role: 'Administrator', icon: 'shield', desc: 'Users, connections, audit log, AI queries' },
              { role: 'Analyst',        icon: 'chart',  desc: 'Ask AI questions, pin charts to Saved Insights' },
              { role: 'Viewer',        icon: 'eye',  desc: 'Browse schemas and open Saved Insights' },
            ].map(r => (
              <div key={r.role} className="flex items-start gap-2 text-xs text-dark-400">
                <Icon name={r.icon} size={15} />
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
    </AuthFrame>
  );
}
