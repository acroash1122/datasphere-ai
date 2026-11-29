import { useState } from 'react';
import { isCloudHost } from './cloudHosts';

// ═══════════════════════════════════════════════════════════
// ConnectionForm — create + edit a PostgreSQL connection
// ═══════════════════════════════════════════════════════════
// Create: every field required. Edit (`initial` given): the password is
// optional — left blank, it is omitted from the body and the server keeps
// the stored one. The SSL toggle follows the host (on for cloud providers)
// until the user flips it by hand.
//
// onSubmit(body) must return a promise; errors are shown by the parent.

const EMPTY = {
  db_type: 'postgresql', connection_name: '', host: 'localhost', port: '5432',
  database_name: '', db_username: '', db_password: '', ssl: false,
};

const inputCls = `w-full bg-dark-900/80 border border-dark-600 rounded-xl px-4 py-2.5
                  text-dark-100 placeholder:text-muted focus:border-primary-500 transition-all`;

function Field({ id, label, className = '', children }) {
  return (
    <div className={className}>
      <label htmlFor={id} className="block text-sm font-medium text-dark-300 mb-1.5">{label}</label>
      {children}
    </div>
  );
}

export default function ConnectionForm({ initial = null, saving = false, onSubmit, onCancel, submitLabel, descriptionId }) {
  const isEdit = !!initial;
  const [form, setForm] = useState(() => (initial ? {
    db_type:         initial.db_type ?? 'postgresql',
    connection_name: initial.connection_name || '',
    host:            initial.host || '',
    port:            String(initial.port ?? '5432'),
    database_name:   initial.database_name || '',
    db_username:     initial.db_username || '',
    db_password:     '',
    ssl:             !!initial.ssl,
  } : EMPTY));
  // Once the user touches the toggle, stop auto-setting it from the host
  const [sslTouched, setSslTouched] = useState(isEdit);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setForm(f => {
      const next = { ...f, [name]: value };
      if (name === 'db_type') {
        next.port = value === 'mongodb' ? '27017' : '5432';
      }
      if (!sslTouched && (name === 'host' || name === 'db_type')) {
        next.ssl = next.db_type === 'postgresql' && isCloudHost(next.host);
      }
      return next;
    });
  };

  const toggleSsl = () => {
    setSslTouched(true);
    setForm(f => ({ ...f, ssl: !f.ssl }));
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const body = {
      connection_name: form.connection_name.trim(),
      host:            form.host.trim(),
      port:            Number(form.port),
      database_name:   form.database_name.trim(),
      db_username:     form.db_username.trim(),
      ssl:             form.ssl,
    };
    if (!isEdit && form.db_type === 'mongodb') body.db_type = form.db_type;
    if (!isEdit || form.db_password) body.db_password = form.db_password;
    onSubmit(body);
  };

  const id = (name) => `${isEdit ? 'edit' : 'new'}-${name}`;

  return (
    <form onSubmit={handleSubmit} aria-describedby={descriptionId} className="grid grid-cols-1 sm:grid-cols-2 gap-4" data-testid="connection-form">
      {!isEdit && (
        <Field id={id('db_type')} label="Database Type" className="col-span-1 sm:col-span-2">
          <select id={id('db_type')} name="db_type" value={form.db_type}
                  onChange={handleChange} className={inputCls}>
            <option value="postgresql">PostgreSQL</option>
            <option value="mongodb">MongoDB</option>
          </select>
        </Field>
      )}

      <Field id={id('connection_name')} label="Connection Name" className="col-span-1 sm:col-span-2">
        <input id={id('connection_name')} type="text" name="connection_name" value={form.connection_name}
               onChange={handleChange} required maxLength={255} className={inputCls}
               placeholder="e.g. Sales Demo DB" />
      </Field>

      <Field id={id('host')} label="Host">
        <input id={id('host')} type="text" name="host" value={form.host}
               onChange={handleChange} required className={inputCls} placeholder="localhost" />
      </Field>

      <Field id={id('port')} label="Port">
        <input id={id('port')} type="number" name="port" value={form.port} min={1} max={65535}
               onChange={handleChange} required className={inputCls} />
      </Field>

      <Field id={id('database_name')} label="Database Name">
        <input id={id('database_name')} type="text" name="database_name" value={form.database_name}
               onChange={handleChange} required className={inputCls} placeholder="datasphere_demo" />
      </Field>

      <Field id={id('db_username')} label="Username">
        <input id={id('db_username')} type="text" name="db_username" value={form.db_username}
               onChange={handleChange} required className={inputCls} placeholder="datasphere_ro"
               autoComplete="off" />
      </Field>

      <Field id={id('db_password')} label="Password" className="col-span-1 sm:col-span-2">
        <input id={id('db_password')} type="password" name="db_password" value={form.db_password}
               onChange={handleChange} required={!isEdit} className={inputCls} autoComplete="new-password"
               placeholder={isEdit ? 'Leave blank to keep the current password' : 'Database password'} />
      </Field>

      {/* SSL toggle */}
      <div className="col-span-1 sm:col-span-2 flex items-center justify-between gap-3 rounded-xl bg-dark-900/50 border border-dark-700/50 px-4 py-3">
        <div>
          <p className="text-sm font-medium text-dark-200">Require SSL</p>
          <p className="text-xs text-muted">
            Needed by cloud providers (Supabase, Neon, RDS…). Turned on automatically for their hosts.
          </p>
        </div>
        <button type="button" role="switch" aria-checked={form.ssl} aria-label="Require SSL" onClick={toggleSsl}
          className={`relative inline-flex h-6 w-11 flex-shrink-0 rounded-full transition-colors
                      ${form.ssl ? 'bg-primary-600' : 'bg-dark-600'}`}>
          <span className={`inline-block h-5 w-5 mt-0.5 rounded-full bg-white shadow transition-transform
                            ${form.ssl ? 'translate-x-[22px]' : 'translate-x-0.5'}`} />
        </button>
      </div>

      <p className="col-span-1 sm:col-span-2 text-xs text-muted">
        The connection is tested before it is saved. Use a read-only role (e.g. <span className="font-mono">datasphere_ro</span>).
      </p>

      <div className="col-span-1 sm:col-span-2 flex flex-col-reverse sm:flex-row gap-3 justify-end">
        {onCancel && <button type="button" onClick={onCancel} disabled={saving} className="btn-secondary">Cancel</button>}
        <button type="submit" disabled={saving} className="btn-primary disabled:opacity-50">
          {saving ? 'Testing connection...' : submitLabel || (isEdit ? 'Test & Save' : 'Connect & Extract Schema')}
        </button>
      </div>
    </form>
  );
}
