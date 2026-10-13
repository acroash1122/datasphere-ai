import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { getSchema } from '../services/connectionService';
import LoadingSpinner from '../components/shared/LoadingSpinner';

export default function SchemaPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [schema, setSchema] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState({});

  useEffect(() => {
    const load = async () => {
      try {
        const { data } = await getSchema(id);
        setSchema(data.schema);
      } catch (err) {
        setError(err.response?.data?.error || 'Failed to load schema. Please try again.');
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [id]);

  const toggle = (name) => setExpanded(p => ({ ...p, [name]: !p[name] }));

  if (loading) return <div className="flex justify-center h-96"><LoadingSpinner size="lg" text="Loading schema..." /></div>;
  if (error) return (
    <div className="card text-center py-16">
      <p className="text-red-400 mb-4">{error}</p>
      <button onClick={() => navigate('/connections')} className="btn-secondary">← Back to Connections</button>
    </div>
  );
  if (!schema) return <div className="card text-center py-16"><p className="text-dark-400">Schema not found.</p></div>;

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-dark-100">Database Schema</h1>
          <p className="text-dark-400 text-sm mt-1">{schema.tables?.length || 0} tables extracted</p>
        </div>
        <div className="flex gap-3">
          <button onClick={() => navigate('/connections')} className="btn-secondary">← Back</button>
          <button onClick={() => navigate(`/chat?connection=${id}`)} className="btn-primary">💬 Query with AI</button>
        </div>
      </div>
      <div className="space-y-3">
        {schema.tables?.map(table => (
          <div key={table.name} className="card !p-0 overflow-hidden">
            <button onClick={() => toggle(table.name)} className="w-full flex items-center justify-between px-5 py-4 hover:bg-dark-700/30 transition-colors">
              <div className="flex items-center gap-3">
                <span className="text-primary-400">📋</span>
                <span className="font-semibold text-dark-100">{table.name}</span>
                <span className="text-xs bg-dark-700 text-dark-300 px-2 py-0.5 rounded-full">{table.columns?.length} cols</span>
              </div>
              <span className={`text-dark-400 transition-transform ${expanded[table.name] ? 'rotate-180' : ''}`}>▼</span>
            </button>
            {expanded[table.name] && (
              <div className="border-t border-dark-700/50 animate-fade-in">
                <table className="w-full text-sm">
                  <thead><tr className="text-dark-400 text-xs uppercase">
                    <th className="text-left px-5 py-3">Column</th>
                    <th className="text-left px-5 py-3">Type</th>
                    <th className="text-left px-5 py-3">Constraints</th>
                    <th className="text-left px-5 py-3">References</th>
                  </tr></thead>
                  <tbody>{table.columns?.map((col, i) => (
                    <tr key={col.name} className={`border-t border-dark-700/30 hover:bg-dark-700/20 ${i % 2 === 0 ? 'bg-dark-800/30' : ''}`}>
                      <td className="px-5 py-2.5 font-mono text-dark-200 text-xs">{col.name}</td>
                      <td className="px-5 py-2.5 text-primary-400 font-mono text-xs">{col.type}</td>
                      <td className="px-5 py-2.5"><div className="flex gap-1.5 flex-wrap">
                        {col.is_primary_key && <span className="text-xs bg-amber-500/10 text-amber-400 border border-amber-500/20 px-2 py-0.5 rounded-full">PK</span>}
                        {col.is_foreign_key && <span className="text-xs bg-blue-500/10 text-blue-400 border border-blue-500/20 px-2 py-0.5 rounded-full">FK</span>}
                        {!col.nullable && <span className="text-xs bg-dark-600 text-dark-300 px-2 py-0.5 rounded-full">NOT NULL</span>}
                      </div></td>
                      <td className="px-5 py-2.5 text-xs text-dark-400 font-mono">{col.references_table ? `→ ${col.references_table}.${col.references_column}` : '—'}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
