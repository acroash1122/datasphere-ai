// Real MongoDB correctness/route comparison; owns an isolated loopback mongod.
// No existing database is reset and no real model is called by this harness.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { isDeepStrictEqual } = require('node:util');
const { createRequire } = require('node:module');
const root = path.resolve(__dirname, '..');
const req = createRequire(path.join(root, 'backend/package.json'));
const { MongoClient, BSON } = req('mongodb');
const compiler = req('./src/services/mongoPlan');
const mongo = req('./src/services/mongoConnection');
const before = require('../backend/tests/fixtures/mongo-rules-before-grammar.cjs');
const after = req('./src/services/mongoRulesPlanner');
const dev = require('../backend/tests/fixtures/mongo-grammar-cases.cjs');
const held = require('../backend/tests/fixtures/mongo-grammar-holdout.json');
const output = path.resolve(process.argv[2] || path.join(root, 'artifacts/mongo-grammar/evaluation-' + Date.now()));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function normalizePlan(plan) {
  return { ...plan, filters: [...plan.filters].map(f => ({ ...f, operator: f.operator ?? 'eq' }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) };
}
function expectedRows(docs, plan) {
  const compared = (left, f) => {
    const right = left instanceof Date ? new Date(f.value + 'T00:00:00Z').getTime() : f.value;
    const value = left instanceof Date ? left.getTime() : left;
    return { eq: value === right, gt: value > right, gte: value >= right, lt: value < right, lte: value <= right }[f.operator ?? 'eq'];
  };
  const groups = new Map();
  for (const d of docs.filter(d => plan.filters.every(f => compared(d[f.field], f)))) {
    let key = plan.group_by == null ? null : d[plan.group_by];
    if (plan.time_bucket === 'month') key = new Date(Date.UTC(key.getUTCFullYear(), key.getUTCMonth(), 1)).toISOString();
    if (key != null) key = String(key);
    groups.set(key, (groups.get(key) || 0) + (plan.operation === 'count' ? 1 : d[plan.measure_field]));
  }
  if (plan.group_by == null) return [[groups.get(null) ?? 0]];
  const rows = [...groups];
  rows.sort((a, b) => plan.sort ? (plan.sort === 'desc' ? b[1] - a[1] : a[1] - b[1]) || a[0].localeCompare(b[0]) : a[0].localeCompare(b[0]));
  return rows.slice(0, plan.limit ?? 101);
}
async function evaluate(planner, fixture, config) {
  const records = [];
  const docs = fixture.docs.map(d => BSON.EJSON.deserialize(d));
  for (const item of fixture.cases) {
    const totalStart = performance.now();
    const planningStart = performance.now();
    const direct = planner.matchDirectMongoRule(item.question, fixture.schema);
    const decision = direct ? { kind: 'planned' } : planner.planMongoRules(item.question, fixture.schema);
    const record = { id: item.id, question: item.question, expected_kind: item.kind ?? 'planned',
      route: direct ? 'direct_rule' : decision.kind === 'unmatched' ? 'qwen' : 'structured_rule',
      decision: decision.kind, qwen_calls: 0, timings: { planning_ms: performance.now() - planningStart } };
    if (decision.kind === 'unmatched') {
      // Controlled fallback returns no plan. These calls establish routing only,
      // not Qwen's semantic accuracy or real generation latency.
      record.qwen_calls = 1; record.outcome = 'unverified_model_fallback';
      record.correct = item.kind === 'unmatched';
    } else if (decision.kind !== 'planned') {
      record.correct = decision.kind === item.kind; record.outcome = decision.kind;
    } else {
      let rows;
      let plan = decision.plan;
      let goldRows;
      if (item.legacySales) {
        const groups = new Map();
        for (const d of docs.filter(d => ['completed', 'shipped'].includes(d.status))) groups.set(d.region, (groups.get(d.region) || 0) + d.total);
        goldRows = [...groups].sort((a, b) => a[0].localeCompare(b[0]));
      } else if (item.expected) goldRows = expectedRows(docs, item.expected);
      if (direct) {
        const execStart = performance.now();
        if (direct.salesByRegion) rows = (await mongo.sumMongoSalesByRegion(config)).map(g => [g._id, g.total_sales]);
        else rows = [[await mongo.countMongoDocuments(config, direct.collection.name, direct.statusFilter)]];
        record.timings.execution_ms = performance.now() - execStart;
        plan = item.expected; // legacy shortcut's equivalent oracle plan
      } else {
        const compileStart = performance.now();
        const compiled = compiler.compileMongoPlan(plan, fixture.schema);
        record.timings.validation_compile_ms = performance.now() - compileStart;
        const execStart = performance.now();
        const groups = await mongo.runMongoAggregation(config, compiled);
        record.timings.execution_ms = performance.now() - execStart;
        rows = plan.group_by ? groups.map(g => [g._id instanceof Date ? g._id.toISOString() : String(g._id), g.value]) : [[groups[0]?.value ?? 0]];
      }
      record.plan = plan; record.rows = rows; record.expected_rows = goldRows;
      record.correct = item.legacySales ? isDeepStrictEqual(rows, goldRows)
        : Boolean(item.expected && isDeepStrictEqual(normalizePlan(plan), normalizePlan(item.expected)) && isDeepStrictEqual(rows, goldRows));
      record.outcome = record.correct ? 'correct_answer' : 'incorrect_execution';
    }
    record.timings.total_ms = performance.now() - totalStart;
    records.push(record);
  }
  const metric = { total: records.length, correct_answers: records.filter(r => r.outcome === 'correct_answer').length,
    correct_clarifications: records.filter(r => r.correct && r.outcome === 'clarify').length,
    correct_unsupported: records.filter(r => r.correct && r.outcome === 'unsupported').length,
    incorrect_executions: records.filter(r => r.outcome === 'incorrect_execution').length,
    rule_path: records.filter(r => r.route !== 'qwen').length,
    qwen_calls: records.reduce((n, r) => n + r.qwen_calls, 0),
    actual_model_generations: 0, model_timeouts: null,
    note: 'Qwen calls use a controlled no-plan fallback; model latency and accuracy are unverified.' };
  return { metric, records };
}
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}
async function main() {
  if (!output.startsWith(path.join(root, 'artifacts') + path.sep)) throw new Error('Output must be inside this repository artifacts directory.');
  if (fs.existsSync(output)) throw new Error('Use a new evidence directory; refusing to overwrite an existing run.');
  fs.mkdirSync(path.join(output, 'mongo'), { recursive: true });
  const exe = process.env.DATASPHERE_MONGOD || 'C:/Program Files/MongoDB/Server/9.0/bin/mongod.exe';
  if (!fs.existsSync(exe)) throw new Error('Set DATASPHERE_MONGOD to your installed mongod executable.');
  const port = await freePort();
  const fd = fs.openSync(path.join(output, 'mongo-process.log'), 'wx');
  const child = spawn(exe, ['--dbpath', path.join(output, 'mongo'), '--port', String(port), '--bind_ip', '127.0.0.1',
    '--auth', '--logpath', path.join(output, 'mongod.log'), '--setParameter', 'diagnosticDataCollectionEnabled=false'],
    { windowsHide: true, stdio: ['ignore', fd, fd] });
  const adminPass = crypto.randomBytes(24).toString('hex');
  const readPass = crypto.randomBytes(24).toString('hex');
  let admin;
  try {
    let first;
    for (let i = 0; i < 60; i++) {
      if (child.exitCode != null) throw new Error('Private mongod stopped during startup; see process log.');
      first = new MongoClient(`mongodb://127.0.0.1:${port}`, { directConnection: true, serverSelectionTimeoutMS: 500 });
      try { await first.connect(); break; } catch { await first.close(); first = null; await sleep(250); }
    }
    if (!first) throw new Error('Private MongoDB did not become ready.');
    await first.db('admin').command({ createUser: 'eval_admin', pwd: adminPass, roles: [{ role: 'root', db: 'admin' }] });
    await first.close();
    admin = new MongoClient(`mongodb://127.0.0.1:${port}`, { auth: { username: 'eval_admin', password: adminPass }, authSource: 'admin', directConnection: true });
    await admin.connect();
    const result = { fixture_note: 'New private auth-enabled MongoDB with synthetic data and read-only execution accounts.',
      baseline: {}, after: {}, holdout_sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'backend/tests/fixtures/mongo-grammar-holdout.json'))).digest('hex') };
    for (const [name, fixture] of [['development', dev], ['holdout', held]]) {
      const database = 'mongo_grammar_' + name;
      const db = admin.db(database);
      await db.collection(fixture.schema.collections[0].name).insertMany(fixture.docs.map(d => BSON.EJSON.deserialize(d)));
      await db.command({ createUser: 'eval_reader', pwd: readPass, roles: [{ role: 'read', db: database }] });
      const config = { host: '127.0.0.1', port, database_name: database, db_username: 'eval_reader', password: readPass, ssl: false };
      result.baseline[name] = await evaluate(before, fixture, config);
      result.after[name] = await evaluate(after, fixture, config);
    }
    fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify({ baseline: Object.fromEntries(Object.entries(result.baseline).map(([n,v]) => [n,v.metric])),
      after: Object.fromEntries(Object.entries(result.after).map(([n,v]) => [n,v.metric])), output }, null, 2));
    if (Object.values(result.after).some(s => s.records.some(r => !r.correct))) process.exitCode = 1;
  } finally {
    if (admin) {
      try { await admin.db('admin').command({ shutdown: 1 }); } catch { /* shutdown closes its own socket */ }
      await admin.close();
    }
    if (child.exitCode == null) child.kill(); // only the child process created above
    fs.closeSync(fd);
    fs.writeFileSync(path.join(output, 'cleanup.json'), JSON.stringify({ stopped_own_child: true, port, data_directory: path.join(output, 'mongo') }));
  }
}
if (require.main === module) main().catch(err => { console.error(err.name + ': ' + err.message); process.exitCode = 1; });
module.exports = { expectedRows, normalizePlan };
