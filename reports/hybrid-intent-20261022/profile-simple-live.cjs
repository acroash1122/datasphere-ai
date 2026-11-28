// One authorized local inference probe; synthetic metadata only, no SQL execution.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { parse } = require('../../backend/node_modules/dotenv');
const root = path.resolve(__dirname, '../..');
const readEnv = file => fs.existsSync(file) ? parse(fs.readFileSync(file)) : {};
const save = report => fs.writeFileSync(path.join(__dirname, 'simple-live-profile.json'), JSON.stringify(report, null, 2));
const column = (name, type, fk) => ({ name, type, is_primary_key: ['course_id', 'enrollment_id', 'grade_id'].includes(name) && !fk,
  is_foreign_key: Boolean(fk), references_table: fk?.[0], references_column: fk?.[1] });

(async () => {
  const backend = readEnv(path.join(root, 'backend/.env'));
  const ai = readEnv(path.join(root, 'ai-pipeline/.env'));
  const key = backend.AI_SERVICE_SECRET || ai.API_SECRET_KEY || ai.INTERNAL_SERVICE_KEY;
  const report = { started_at: new Date().toISOString(), real_model: true, synthetic_schema: true,
    sql_execution: false, total_ram_gib: +(os.totalmem()/2**30).toFixed(2),
    free_ram_gib: +(os.freemem()/2**30).toFixed(2) };
  if (!key) { save({ ...report, outcome: 'NOT RUN', reason: 'No configured internal service key' }); return; }
  let health;
  try {
    health = await (await fetch('http://127.0.0.1:8000/health', { signal: AbortSignal.timeout(5000) })).json();
  } catch { save({ ...report, outcome: 'NOT RUN', reason: 'Existing AI service not reachable' }); return; }
  report.health = { model_loaded: health.model_loaded === true, device: health.device,
    dtype: health.dtype, startup_load_seconds: health.load_seconds };
  if (!health.model_loaded) { save({ ...report, outcome: 'NOT RUN', reason: 'Existing model is not loaded; no additional model was started' }); return; }
  const schema = { tables: [
    { name: 'courses', columns: [column('course_id', 'integer'), column('course_name', 'text'), column('instructor_name', 'text'), column('credits', 'integer')] },
    { name: 'enrollments', columns: [column('enrollment_id', 'integer'), column('student_id', 'integer'), column('course_id', 'integer', ['courses', 'course_id']), column('semester', 'text'), column('year', 'integer')] },
    { name: 'grades', columns: [column('grade_id', 'integer'), column('enrollment_id', 'integer', ['enrollments', 'enrollment_id']), column('grade', 'text'), column('marks', 'integer')] },
  ] };
  const started = Date.now();
  const timer = setInterval(() => console.log(`AI probe: ${Math.round((Date.now()-started)/1000)} seconds elapsed; awaiting the existing service.`), 20000);
  try {
    const response = await fetch('http://127.0.0.1:8000/pipeline/run', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-service-key': key },
      body: JSON.stringify({ user_prompt: 'Show the top 5 courses by average marks.', schema_json: schema }),
      signal: AbortSignal.timeout(190000),
    });
    const body = await response.json();
    report.http_status = response.status;
    report.outcome = body.status || 'HTTP_FAILURE';
    report.error_code = body.error_code || null;
    report.elapsed_ms = Date.now()-started;
    report.timings = body.timings || null;
    report.semantic_diagnostics = body.semantic_diagnostics || null;
    report.attempts = (body.attempts || []).map(a => ({ attempt: a.attempt, status: a.status, latency_ms: a.latency_ms }));
    report.stages = (body.stages || []).map(s => ({ stage: s.stage, latency_ms: s.latency_ms }));
  } catch (error) {
    report.outcome = error.name === 'TimeoutError' ? 'TIMEOUT' : 'UNAVAILABLE';
    report.elapsed_ms = Date.now()-started;
  } finally {
    clearInterval(timer);
    save(report);
    console.log(JSON.stringify(report, null, 2));
  }
})().catch(() => { console.error('Local diagnostic could not complete; no credentials were logged.'); process.exitCode = 1; });
