import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth, PERMISSIONS } from '../context/AuthContext';
import { getConnections } from '../services/connectionService';
import { addDashboardChart, createDashboard, getDashboard, getDashboards, removeDashboardChart, saveDashboardLayout } from '../services/dashboardService';
import ConfirmDialog from '../components/shared/ConfirmDialog';
import { errorMessage } from '../services/api';

import { getInsights } from '../services/insightService';
import { rerunQuery } from '../services/askService';

const ChartView = lazy(() => import('../components/charts/ChartView'));

export default function DashboardsPage() {
  const { id } = useParams();
  return id ? <DashboardDetails key={id} id={id} /> : <DashboardList />;
}

function DashboardList() {
  const { can } = useAuth();
  const canCreate = can(PERMISSIONS.INSIGHTS_PIN);
  const navigate = useNavigate();
  const [boards, setBoards] = useState(null);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [connections, setConnections] = useState(null);
  const [connectionError, setConnectionError] = useState('');
  const [form, setForm] = useState({ name: '', connection_id: '' });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    let active = true;
    getDashboards().then(({ data }) => {
      if (active) setBoards(data.dashboards);
    }).catch(err => {
      if (active) setError(errorMessage(err, 'Could not load dashboards.'));
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!showForm || !canCreate) return;
    let active = true;
    getConnections().then(({ data }) => {
      if (active) setConnections(data.connections);
    }).catch(err => {
      if (active) setConnectionError(errorMessage(err, 'Could not load connections.'));
    });
    return () => { active = false; };
  }, [showForm, canCreate]);

  const start = () => {
    setConnections(null);
    setConnectionError('');
    setSaveError('');
    setForm({ name: '', connection_id: '' });
    setShowForm(true);
  };

  const submit = async event => {
    event.preventDefault();
    if (!canCreate || saving || !form.name.trim() || !form.connection_id) return;
    setSaving(true);
    setSaveError('');
    try {
      const { data } = await createDashboard(form);
      navigate(`/dashboard/${data.dashboard.id}`);
    } catch (err) {
      setSaveError(errorMessage(err, 'Could not create the dashboard.'));
    } finally {
      setSaving(false);
    }
  };

  return <div className="space-y-6">
    <header className="page-header">
      <div>
        <h1>Dashboards</h1>
        <p className="text-muted mt-1">Create and reopen dashboards for a single database.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Link to="/insights" className="btn-secondary">Saved Insights</Link>
        {canCreate && !showForm && <button type="button" className="btn-primary" onClick={start}>New dashboard</button>}
      </div>
    </header>

    {showForm && canCreate && <form onSubmit={submit} className="card max-w-xl space-y-4">
      <h2 className="text-lg font-semibold">Create dashboard</h2>
      {connectionError && <p role="alert" className="text-red-400">{connectionError}</p>}
      {saveError && <p role="alert" className="text-red-400">{saveError}</p>}
      <label className="block space-y-1">
        <span>Dashboard name</span>
        <input className="input-field" required maxLength={120} value={form.name} disabled={saving}
          onChange={event => setForm({ ...form, name: event.target.value })} />
      </label>
      <label className="block space-y-1">
        <span>Database connection</span>
        <select className="input-field" required disabled={saving || !connections?.length}
          value={form.connection_id} onChange={event => setForm({ ...form, connection_id: event.target.value })}>
          <option value="">Choose a connection</option>
          {connections?.map(connection => <option value={connection.id} key={connection.id}>
            {connection.connection_name} ({connection.db_type === 'mongodb' ? 'MongoDB' : 'PostgreSQL'})
          </option>)}
        </select>
      </label>
      {connections?.length === 0 && <p className="text-sm text-muted">Add a database on the <Link className="underline" to="/connections">Connections</Link> page first.</p>}
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary" disabled={saving || !form.name.trim() || !form.connection_id}>
          {saving ? 'Creating…' : 'Create dashboard'}
        </button>
        <button className="btn-secondary" type="button" onClick={() => setShowForm(false)} disabled={saving}>Cancel</button>
      </div>
    </form>}

    {error && <p role="alert" className="text-red-400">{error}</p>}
    {!boards && !error && <p role="status" className="text-muted">Loading dashboards…</p>}
    {boards?.length === 0 && !showForm && <p className="empty-state">No dashboards yet.</p>}
    {!!boards?.length && <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {boards.map(board => <li key={board.id} className="card space-y-2">
        <Link to={`/dashboard/${board.id}`} className="font-semibold break-words hover:underline">{board.name}</Link>
        <p className="text-sm text-muted break-words">{board.connection?.name || 'Connection unavailable'}</p>
      </li>)}
    </ul>}
  </div>;
}

function DashboardDetails({ id }) {
  const [board, setBoard] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    getDashboard(id).then(({ data }) => {
      if (active) setBoard(data.dashboard);
    }).catch(err => {
      if (active) setError(errorMessage(err, 'Could not open the dashboard.'));
    });
    return () => { active = false; };
  }, [id]);

  return <div className="space-y-5">
    <Link to="/dashboard" className="btn-secondary">← All dashboards</Link>
    {error && <p role="alert" className="text-red-400">{error}</p>}
    {!board && !error && <p role="status" className="text-muted">Loading dashboard…</p>}
    {board && <>
      <header className="page-header">
        <div>
          <h1>{board.name}</h1>
          <p className="text-sm text-muted">{board.connection?.name || 'Connection unavailable'}</p>
        </div>
      </header>
      <DashboardCharts board={board} onChartsChange={charts => setBoard(previous => ({ ...previous, charts }))} />
    </>}
  </div>;
}

async function getConnectionInsights(connectionId) {
  const { data } = await getInsights();
  return data.insights.filter(insight => insight.connection_id === connectionId);
}

function DashboardCharts({ board, onChartsChange }) {
  const [choices, setChoices] = useState(null);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState(null);
  const [saved, setSaved] = useState(false);
  const [removing, setRemoving] = useState(null);
  const [removeError, setRemoveError] = useState('');
  const [removed, setRemoved] = useState('');
  const [firstChart, setFirstChart] = useState(null);
  const { can } = useAuth();
  const charts = draft ?? board.charts ?? [];

  const move = (from, to) => {
    if (from === to || from < 0 || to < 0 || to >= charts.length) return;
    const reordered = [...charts];
    const [card] = reordered.splice(from, 1);
    reordered.splice(to, 0, card);
    setDraft(reordered);
  };

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const { data } = await saveDashboardLayout(board.id, draft.map(({ id, width }) => ({ id, width })));
      onChartsChange(data.charts);
      setDraft(null);
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err, 'Could not save the layout.'));
    } finally {
      setBusy(false);
    }
  };
  const candidates = choices?.filter(item => !charts.some(chart => chart.id === item.id));
  const supportsCharts = ['postgresql', 'mongodb'].includes(board.connection?.type);

  const showFirstChart = board.can_edit && supportsCharts && charts.length === 0;
  const chatUrl = `/chat?connection=${encodeURIComponent(board.connection_id)}`;

  useEffect(() => {
    if (!showFirstChart) return;
    let active = true;
    setFirstChart(null);
    getConnectionInsights(board.connection_id)
      .then(items => { if (active) setFirstChart(items); })
      .catch(() => { if (active) setFirstChart(false); });
    return () => { active = false; };
  }, [showFirstChart, board.connection_id]);

  const load = async () => {
    setBusy(true);
    setError('');
    try {
      setChoices(await getConnectionInsights(board.connection_id));
    } catch (err) {
      setError(errorMessage(err, 'Could not load saved insights.'));
    } finally {
      setBusy(false);
    }
  };
  const add = async event => {
    event.preventDefault();
    if (!selected || busy) return;
    setBusy(true);
    setError('');
    try {
      const { data } = await addDashboardChart(board.id, selected);
      onChartsChange(data.charts);
      setSelected('');
      setChoices(null);
    } catch (err) {
      setError(errorMessage(err, 'Could not add this chart.'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setRemoveError('');
    try {
      const { data } = await removeDashboardChart(board.id, removing.id);
      onChartsChange(data.charts);
      setRemoved(`Removed “${removing.title}” from this dashboard.`);
      setRemoving(null);
    } catch (err) {
      setRemoveError(errorMessage(err, 'Could not remove this chart.'));
    } finally {
      setBusy(false);
    }
  };

  return <section aria-label="Dashboard charts" className="space-y-4">
    {board.can_edit && supportsCharts && charts.length > 0 && choices === null && !draft &&
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary" type="button" onClick={load} disabled={busy}>Add saved chart</button>
        {charts.length > 0 && <button className="btn-secondary" type="button" disabled={busy}
          onClick={() => { setDraft(charts.map(chart => ({ ...chart, width: chart.width ?? 1 }))); setSaved(false); setError(''); }}>
          Edit layout
        </button>}
      </div>}
    {draft && <div className="flex flex-wrap items-center gap-2">
      <button className="btn-primary" type="button" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save layout'}</button>
      <button className="btn-secondary" type="button" disabled={busy}
        onClick={() => { setDraft(null); setError(''); }}>Cancel layout edits</button>
    </div>}
    {removed && <p role="status" className="text-sm text-muted">{removed}</p>}
    {saved && <p role="status" className="text-sm text-muted">Layout saved.</p>}
    {choices !== null && <form className="card max-w-xl space-y-4" onSubmit={add}>
      {candidates.length ? <label className="block space-y-1">
        <span>Saved chart</span>
        <select className="input-field" value={selected} onChange={event => setSelected(event.target.value)} disabled={busy}>
          <option value="">Choose a chart</option>
          {candidates.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
      </label> : <p className="text-muted">No more saved charts from this connection. Pin a chart in AI Chat first.</p>}
      <div className="flex gap-2">
        {candidates.length > 0 && <button className="btn-primary" disabled={!selected || busy}>Add chart</button>}
        {!candidates.length && can(PERMISSIONS.QUERY_ASK) && <Link className="btn-primary" to={chatUrl}>Ask a question</Link>}
        <button className="btn-secondary" type="button" disabled={busy} onClick={() => { setChoices(null); setSelected(''); setError(''); }}>Close</button>
      </div>
    </form>}
    {error && <p role="alert" className="text-red-400">{error}</p>}
    {charts.length === 0 && choices === null && <div className="empty-state space-y-3">
      <p>No charts on this dashboard yet.</p>
      {showFirstChart && firstChart === null && <p role="status" className="text-muted">Checking saved charts…</p>}
      {showFirstChart && firstChart === false && <>
        <p className="text-muted">Could not check saved charts. Try opening the chart picker again.</p>
        <button className="btn-primary" type="button" onClick={load} disabled={busy}>Add saved chart</button>
      </>}
      {showFirstChart && firstChart?.length > 0 &&
        <button className="btn-primary" type="button" onClick={() => setChoices(firstChart)} disabled={busy}>Add saved chart</button>}
      {showFirstChart && firstChart?.length === 0 && can(PERMISSIONS.QUERY_ASK) && <>
        <p className="text-muted">Pin an answer in AI Chat, then come back and add it to this dashboard.</p>
        <Link className="btn-primary" to={chatUrl}>Ask a question</Link>
      </>}
    </div>}
    {charts.length > 0 && <div className="grid gap-4 xl:grid-cols-2">
      {charts.map((chart, index) => <div key={chart.id}
        className={`min-w-0 space-y-2 ${chart.width === 2 ? 'xl:col-span-2' : ''}`}
        onDragOver={draft && !busy ? event => event.preventDefault() : undefined}
        onDrop={draft && !busy ? event => {
          event.preventDefault();
          const id = event.dataTransfer.getData('text/x-datasphere-chart');
          move(charts.findIndex(item => item.id === id), index);
        } : undefined}>
        {draft && <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dark-700 bg-dark-900 p-2">
          <span draggable={!busy} className="cursor-grab px-2 text-muted"
            onDragStart={event => {
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('text/x-datasphere-chart', chart.id);
            }}>⠿ Drag</span>
          <button type="button" className="btn-secondary" disabled={busy || index === 0}
            aria-label={`Move ${chart.title} earlier`} onClick={() => move(index, index - 1)}>↑</button>
          <button type="button" className="btn-secondary" disabled={busy || index === charts.length - 1}
            aria-label={`Move ${chart.title} later`} onClick={() => move(index, index + 1)}>↓</button>
          <button type="button" className="btn-secondary" disabled={busy}
            aria-label={`Set ${chart.title} to ${chart.width === 2 ? 'half' : 'full'} width`}
            onClick={() => setDraft(charts.map(item => item.id === chart.id ? { ...item, width: item.width === 2 ? 1 : 2 } : item))}>
            {chart.width === 2 ? 'Half width' : 'Full width'}
          </button>
        </div>}
        <DashboardChart chart={chart} available={supportsCharts}
          onRemove={board.can_edit && !draft && choices === null && !busy ? () => {
            setRemoveError('');
            setRemoved('');
            setRemoving(chart);
          } : undefined} />
      </div>)}
    </div>}
    {removing && <ConfirmDialog title="Remove chart?"
      message={`Remove “${removing.title}” from this dashboard? You can add it again from Saved Insights.`}
      confirmLabel="Remove chart" busy={busy} error={removeError}
      onConfirm={remove} onCancel={() => setRemoving(null)} />}
  </section>;
}

function DashboardChart({ chart, available, onRemove }) {
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async () => {
    setBusy(true);
    setError('');
    try {
      const { data } = await rerunQuery(chart.trace_id);
      if (data.result) setResult(data.result);
      else setError('The saved query did not return a result.');
    } catch (err) {
      setError(errorMessage(err, 'Could not run this chart.'));
    } finally {
      setBusy(false);
    }
  };

  return <article className="card min-w-0 space-y-4">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <Link to={`/insights/${chart.id}`} className="font-semibold hover:underline">{chart.title}</Link>
      <div className="flex items-center gap-2">
        <button type="button" className="btn-secondary" disabled={busy || !available} onClick={run}>
          {busy ? 'Running…' : result ? 'Refresh chart' : 'Run chart'}
        </button>
        {onRemove && <details className="relative">
          <summary className="btn-secondary cursor-pointer list-none" aria-label={`Actions for ${chart.title}`}>⋯</summary>
          <div className="card absolute right-0 z-10 mt-2 min-w-max p-2">
            <button type="button" className="btn-secondary" onClick={event => {
              event.currentTarget.closest('details').open = false;
              onRemove();
            }}>Remove from dashboard</button>
          </div>
        </details>}
      </div>
    </header>
    {error && <p role="alert" className="text-red-400">{error}</p>}
    {result && <Suspense fallback={<p role="status">Loading chart…</p>}>
      <ChartView {...result} question={chart.question || chart.title} initialChart={chart.chart_config} readOnly />
    </Suspense>}
  </article>;
}
