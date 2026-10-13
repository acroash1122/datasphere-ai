import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { createConnection, getConnections } from '../services/connectionService';
import LoadingSpinner from '../components/shared/LoadingSpinner';

export default function ConnectionPage() {
  const [connections, setConnections] = useState([]);
  const [loading, setLoading]   = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving]     = useState(false);
  const [error, setError]       = useState('');
  const [success, setSuccess]   = useState('');
  const navigate = useNavigate();

  const [form, setForm] = useState({
    connection_name: '', host: 'localhost', port: '5432',
    database_name: '', db_username: '', db_password: ''
  });

  useEffect(() => { loadConnections(); }, []);

  const loadConnections = async () => {
    try {
      const { data } = await getConnections();
      setConnections(data.connections);
    } catch (err) {
      console.error('Failed to load connections:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleChange = (e) => setForm({ ...form, [e.target.name]: e.target.value });

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(''); setSuccess('');
    setSaving(true);
    try {
      const { data } = await createConnection(form);
      setSuccess(`Connected! ${data.schema_table_count} tables extracted.`);
      setShowForm(false);
      setForm({ connection_name: '', host: 'localhost', port: '5432',
                database_name: '', db_username: '', db_password: '' });
      loadConnections();
    } catch (err) {
      setError(err.response?.data?.error || 'Connection failed.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return (
    <div className="flex items-center justify-center h-96">
      <LoadingSpinner size="lg" text="Loading connections..." />
    </div>
  );

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-dark-100">Database Connections</h1>
          <p className="text-dark-400 text-sm mt-1">
            Connect your PostgreSQL databases for AI-powered analytics
          </p>
        </div>
        <button onClick={() => setShowForm(!showForm)}
                className="btn-primary flex items-center gap-2">
          <span className="text-lg">+</span>
          New Connection
        </button>
      </div>

      {/* Success / Error Messages */}
      {success && (
        <div className="bg-green-500/10 border border-green-500/30 text-green-400
                       text-sm rounded-xl px-4 py-3 animate-slide-up">
          ✓ {success}
        </div>
      )}
      {error && (
        <div className="bg-red-500/10 border border-red-500/30 text-red-400
                       text-sm rounded-xl px-4 py-3 animate-slide-up">
          {error}
        </div>
      )}

      {/* Connection Form */}
      {showForm && (
        <div className="card animate-slide-up">
          <h2 className="text-lg font-semibold text-dark-100 mb-4">Add PostgreSQL Connection</h2>
          <form onSubmit={handleSubmit} className="grid grid-cols-2 gap-4">
            <div className="col-span-2">
              <label className="block text-sm font-medium text-dark-300 mb-1.5">
                Connection Name
              </label>
              <input type="text" name="connection_name" value={form.connection_name}
                     onChange={handleChange} required
                     className="w-full bg-dark-900/80 border border-dark-600 rounded-xl
                                px-4 py-2.5 text-dark-100 placeholder-dark-500
                                focus:border-primary-500 transition-all"
                     placeholder="e.g. Production Analytics DB" />
            </div>

            <div>
              <label className="block text-sm font-medium text-dark-300 mb-1.5">Host</label>
              <input type="text" name="host" value={form.host}
                     onChange={handleChange} required
                     className="w-full bg-dark-900/80 border border-dark-600 rounded-xl
                                px-4 py-2.5 text-dark-100 focus:border-primary-500 transition-all"
                     placeholder="localhost" />
            </div>

            <div>
              <label className="block text-sm font-medium text-dark-300 mb-1.5">Port</label>
              <input type="number" name="port" value={form.port}
                     onChange={handleChange} required
                     className="w-full bg-dark-900/80 border border-dark-600 rounded-xl
                                px-4 py-2.5 text-dark-100 focus:border-primary-500 transition-all" />
            </div>

            <div>
              <label className="block text-sm font-medium text-dark-300 mb-1.5">
                Database Name
              </label>
              <input type="text" name="database_name" value={form.database_name}
                     onChange={handleChange} required
                     className="w-full bg-dark-900/80 border border-dark-600 rounded-xl
                                px-4 py-2.5 text-dark-100 focus:border-primary-500 transition-all"
                     placeholder="my_database" />
            </div>

            <div>
              <label className="block text-sm font-medium text-dark-300 mb-1.5">Username</label>
              <input type="text" name="db_username" value={form.db_username}
                     onChange={handleChange} required
                     className="w-full bg-dark-900/80 border border-dark-600 rounded-xl
                                px-4 py-2.5 text-dark-100 focus:border-primary-500 transition-all"
                     placeholder="postgres" />
            </div>

            <div className="col-span-2">
              <label className="block text-sm font-medium text-dark-300 mb-1.5">Password</label>
              <input type="password" name="db_password" value={form.db_password}
                     onChange={handleChange} required
                     className="w-full bg-dark-900/80 border border-dark-600 rounded-xl
                                px-4 py-2.5 text-dark-100 focus:border-primary-500 transition-all"
                     placeholder="Database password" />
            </div>

            <div className="col-span-2 flex gap-3 justify-end mt-2">
              <button type="button" onClick={() => setShowForm(false)}
                      className="btn-secondary">Cancel</button>
              <button type="submit" disabled={saving} className="btn-primary disabled:opacity-50">
                {saving ? 'Connecting...' : 'Connect & Extract Schema'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Connection Cards */}
      {connections.length === 0 ? (
        <div className="card text-center py-16">
          <div className="text-5xl mb-4">🔗</div>
          <h3 className="text-lg font-semibold text-dark-200 mb-2">No connections yet</h3>
          <p className="text-dark-400 text-sm">
            Add your first PostgreSQL connection to start querying with AI
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {connections.map(conn => (
            <div key={conn.id} className="card cursor-pointer group"
                 onClick={() => navigate(`/schema/${conn.id}`)}>
              <div className="flex items-start justify-between">
                <div>
                  <h3 className="font-semibold text-dark-100 group-hover:text-primary-400
                                 transition-colors">
                    {conn.connection_name}
                  </h3>
                  <p className="text-sm text-dark-400 mt-1">
                    {conn.host} • {conn.database_name}
                  </p>
                </div>
                <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full
                                 text-xs font-medium
                                 ${conn.status === 'CONNECTED'
                                   ? 'bg-green-500/10 text-green-400 border border-green-500/20'
                                   : 'bg-red-500/10 text-red-400 border border-red-500/20'
                                 }`}>
                  <span className={`w-1.5 h-1.5 rounded-full
                                   ${conn.status === 'CONNECTED' ? 'bg-green-400' : 'bg-red-400'}`} />
                  {conn.status}
                </span>
              </div>
              <p className="text-xs text-dark-500 mt-3">
                Created {new Date(conn.created_at).toLocaleDateString()}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
