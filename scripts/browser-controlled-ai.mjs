import http from 'node:http';

const port = Number(process.env.CONTROLLED_AI_PORT || 8001);
let runs = 0;
const service = http.createServer((req, res) => {
  const body = [];
  req.on('data', chunk => body.push(chunk));
  req.on('end', () => {
    if (req.url === '/health') {
      return json(res, 200, { status: 'ok', model_loaded: true, model_loading: false, device: 'controlled', dtype: null, llm_fallback: 'off', model_backend: 'controlled-test-double' });
    }
    if (req.url === '/__test/stats' && req.headers['x-service-key'] === process.env.API_SECRET_KEY) return json(res, 200, { runs });
    if (req.url === '/ready') {
      if (req.headers['x-service-key'] !== process.env.API_SECRET_KEY) return json(res, 401, { detail: 'Unauthorized service call' });
      return json(res, 200, { state: 'ready', model_loaded: true, device: 'controlled' });
    }
    if (req.url !== '/pipeline/run' || req.method !== 'POST') return json(res, 404, { detail: 'Not found' });
    if (req.headers['x-service-key'] !== process.env.API_SECRET_KEY) return json(res, 401, { detail: 'Unauthorized service call' });
    const request = JSON.parse(Buffer.concat(body).toString('utf8') || '{}');
    runs++;
    const question = String(request.user_prompt || '').toLowerCase();
    const traceId = String(req.headers['x-trace-id'] || 'controlled-trace');
    if (question.includes('browser unavailable fixture')) {
      return json(res, 503, { detail: 'Synthetic AI service unavailable' });
    }
    if (/\b(delete|drop|truncate|insert|update|alter|grant|revoke)\b/.test(question)) {
      return json(res, 200, {
        status: 'BLOCKED', trace_id: traceId, intent: { intent: 'WRITE', confidence: 1 }, plan: null,
        sql_query: null, validation: { status: 'BLOCKED', errors: ['Read-only analysis only'], trace: ['controlled write guard'] },
        attempts: [], reasoning_trace: ['controlled test double'], stages: [
          { stage: 'INTENT', latency_ms: 0, payload: { intent: 'WRITE', confidence: 1 } },
          { stage: 'BLOCKED', latency_ms: 0, payload: { errors: ['Read-only analysis only'] } },
        ], clarify_message: null, error: 'Read-only analysis only', external_calls: 0, timings: { total_ms: 1 },
      });
    }
    if (question.includes('show name')) {
      return json(res, 200, {
        status: 'CLARIFY', trace_id: traceId, intent: { intent: 'LIST', confidence: 0.6 }, plan: null,
        sql_query: null, validation: null, attempts: [], reasoning_trace: ['controlled ambiguity'], stages: [
          { stage: 'INTENT', latency_ms: 0, payload: { confidence: 0.6 } },
          { stage: 'CLARIFY', latency_ms: 0, payload: { clarify_message: 'Which name do you mean?' } },
        ], clarify_message: 'Which name do you mean?', error: null, external_calls: 0, timings: { total_ms: 1 },
      });
    }
    // Only test fixtures: SQL still executes against the owned synthetic DB.
    const sql = question.includes('browser wide fixture')
      ? "SELECT id, name || repeat('long-value-', 30) AS long_label, email, region FROM customers ORDER BY id LIMIT 60"
      : question.includes('browser empty fixture')
        ? 'SELECT id, name FROM customers WHERE id < 0 LIMIT 60'
        : 'SELECT COUNT(*) AS customer_count FROM customers LIMIT 1000';
    const approve = () => json(res, 200, {
      status: 'APPROVED', trace_id: traceId, intent: { intent: 'COUNT', confidence: 1, operations: ['COUNT'] },
      plan: { tables: ['customers'], joins: [], plan_steps: ['Count customers'] },
      sql_query: sql,
      validation: { status: 'APPROVED', errors: [], trace: ['read-only check passed', 'schema check passed', 'added LIMIT 1000'] },
      attempts: [{ attempt: 1, sql, status: 'APPROVED', errors: [], latency_ms: 1 }],
      reasoning_trace: ['controlled test double'], stages: [
        { stage: 'INTENT', latency_ms: 0, payload: { confidence: 1 } },
        { stage: 'PLAN', latency_ms: 0, payload: { tables: ['customers'] } },
        { stage: 'GENERATED', latency_ms: 1, payload: { sql } },
          { stage: 'VALIDATED', latency_ms: 0, payload: { status: 'APPROVED', sql, errors: [], trace: [] } },
      ], clarify_message: null, error: null, external_calls: 0, timings: { total_ms: 1 },
    });
    if (question.includes('browser pending fixture')) setTimeout(approve, 1500);
    else approve();
  });
});

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
}

service.listen(port, '127.0.0.1');
