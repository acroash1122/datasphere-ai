const { validationResult } = require('express-validator');
const logger               = require('../config/logger');
const { SavedInsight, User, DatabaseConnection } = require('../models');
const audit                = require('../services/audit.service');
const { findApproved, findExecutedMongo, findQuestion } = require('./ask.controller');
const { isUuid }           = require('../utils/uuid');
const { canAccessTrace }   = require('../services/conversation.service');

// Saved Insights (plan 6.4, API_CONTRACT.md §3). An insight is the trace of
// an APPROVED query + chart settings — never result rows. Opening one re-runs
// the approved SQL via POST /api/queries/:traceId/rerun.
// Every query is scoped to req.user.workspaceId; anything else is a 404.

const NOT_FOUND   = { error: 'Insight not found' };
const CHART_TYPES = ['kpi', 'line', 'bar', 'pie', 'table'];
const INDEX_KEYS  = ['x', 'label', 'value'];        // single column index
const LIST_KEYS   = ['y', 'values'];                // index or list of indices
const MAX_INDEX   = 1000;

const isIndex = (v) => Number.isInteger(v) && v >= 0 && v < MAX_INDEX;

// express-validator custom(): throws a message on a bad chart_config
exports.validateChartConfig = (cfg) => {
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
    throw new Error('chart_config must be an object');
  }
  if (!CHART_TYPES.includes(cfg.type)) {
    throw new Error(`chart_config.type must be one of ${CHART_TYPES.join(', ')}`);
  }
  for (const k of INDEX_KEYS) {
    if (cfg[k] !== undefined && cfg[k] !== null && !isIndex(cfg[k])) {
      throw new Error(`chart_config.${k} must be a column index`);
    }
  }
  for (const k of LIST_KEYS) {
    const v = cfg[k];
    if (v === undefined || v === null) continue;
    const ok = isIndex(v) || (Array.isArray(v) && v.length <= 20 && v.every(isIndex));
    if (!ok) throw new Error(`chart_config.${k} must be a column index or a list of them`);
  }
  return true;
};

// Only the contract keys are stored (unknown keys are dropped)
function cleanChartConfig(cfg) {
  const out = { type: cfg.type };
  for (const k of [...INDEX_KEYS, ...LIST_KEYS]) {
    if (cfg[k] !== undefined && cfg[k] !== null) out[k] = cfg[k];
  }
  return out;
}

const WITH_CREATOR = { include: [{ model: User, as: 'Creator', attributes: ['name'] }] };

function formatInsight(i) {
  return {
    id:              i.id,
    title:           i.title,
    trace_id:        i.trace_id,
    connection_id:   i.connection_id,
    question:        i.question,
    chart_config:    i.chart_config,
    created_by:      i.created_by,
    created_by_name: i.Creator ? i.Creator.name : null,
    created_at:      i.created_at,
  };
}

async function findInWorkspace(req, id) {
  if (!isUuid(id)) return null;
  return SavedInsight.findOne({ where: { id, workspace_id: req.user.workspaceId }, ...WITH_CREATOR });
}

// ── GET /api/insights ────────────────────────────────────────────────────────
exports.listInsights = async (req, res) => {
  try {
    const insights = await SavedInsight.findAll({
      where: { workspace_id: req.user.workspaceId },
      ...WITH_CREATOR,
      order: [['created_at', 'DESC']],
    });
    return res.status(200).json({ insights: insights.map(formatInsight) });
  } catch (err) {
    logger.error('List insights error', { error: err.message });
    return res.status(500).json({ error: 'Internal server error.' });
  }
};

// ── GET /api/insights/:insightId ─────────────────────────────────────────────
exports.getInsight = async (req, res) => {
  try {
    const insight = await findInWorkspace(req, req.params.insightId);
    if (!insight) return res.status(404).json(NOT_FOUND);
    return res.status(200).json({ insight: formatInsight(insight) });
  } catch (err) {
    logger.error('Get insight error', { error: err.message });
    return res.status(500).json({ error: 'Internal server error.' });
  }
};

// ── POST /api/insights ───────────────────────────────────────────────────────
// { title, trace_id, chart_config }. The trace must have an APPROVED VALIDATED
// event in the caller's workspace; connection_id and question are copied from
// the trace, never taken from the body.
exports.createInsight = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({ error: errors.array()[0].msg });
  }
  try {
    const { title, trace_id } = req.body;
    const workspaceId = req.user.workspaceId;

    if (!(await canAccessTrace(trace_id, req.user))) {
      return res.status(404).json({ error: 'No approved query found for this trace.' });
    }

    const approved = await findApproved(trace_id, workspaceId);
    const validated = approved ?? await findExecutedMongo(trace_id, workspaceId);
    if (!validated) {
      return res.status(404).json({ error: 'No approved query found for this trace.' });
    }
    const conn = validated.connection_id && await DatabaseConnection.findOne({
      where: { id: validated.connection_id, workspace_id: workspaceId },
    });
    if (!conn || conn.db_type !== (approved ? 'postgresql' : 'mongodb')) {
      return res.status(404).json({ error: 'Connection not found' });
    }

    const created = await SavedInsight.create({
      workspace_id:  workspaceId,
      created_by:    req.user.id,
      connection_id: conn.id,
      title,
      trace_id,
      question:      await findQuestion(trace_id, workspaceId),
      chart_config:  cleanChartConfig(req.body.chart_config),
    });

    await audit.record({
      traceId: trace_id, workspaceId, userId: req.user.id, connectionId: conn.id,
      eventType: 'INSIGHT_SAVED',
      payload: { insight_id: created.id, title, chart_type: created.chart_config.type },
    });

    const insight = await SavedInsight.findByPk(created.id, WITH_CREATOR);
    return res.status(201).json({ insight: formatInsight(insight) });
  } catch (err) {
    logger.error('Create insight error', { error: err.message });
    return res.status(500).json({ error: 'Internal server error.' });
  }
};

// ── DELETE /api/insights/:insightId ──────────────────────────────────────────
// Admin: any insight of the workspace. Editor: only the ones they pinned.
exports.deleteInsight = async (req, res) => {
  try {
    const insight = await findInWorkspace(req, req.params.insightId);
    if (!insight) return res.status(404).json(NOT_FOUND);

    if (req.user.role !== 'ROLE_ADMIN' && insight.created_by !== req.user.id) {
      return res.status(403).json({ error: 'Access denied. Analysts can only delete insights they pinned.' });
    }

    await insight.destroy();
    await audit.record({
      traceId: insight.trace_id, workspaceId: req.user.workspaceId, userId: req.user.id,
      connectionId: insight.connection_id, eventType: 'INSIGHT_DELETED',
      payload: { insight_id: insight.id, title: insight.title, pinned_by: insight.created_by },
    });
    return res.status(200).json({ message: 'Insight deleted.' });
  } catch (err) {
    logger.error('Delete insight error', { error: err.message });
    return res.status(500).json({ error: 'Internal server error.' });
  }
};


exports.shareToSlack = async (req, res) => {
  const workspaceId = process.env.SLACK_INSIGHTS_WORKSPACE_ID;
  if (!workspaceId || req.user.workspaceId !== workspaceId) {
    return res.status(403).json({ error: 'Slack sharing is unavailable for this workspace.' });
  }

  try {
    const insight = await findInWorkspace(req, req.params.insightId);
    if (!insight) return res.status(404).json(NOT_FOUND);

    const webhook = new URL(process.env.SLACK_INSIGHTS_WEBHOOK_URL);
    const link = new URL(
      `/insights/${encodeURIComponent(insight.id)}`,
      process.env.INVITATION_APP_URL || process.env.FRONTEND_URL,
    );

    if (webhook.origin !== 'https://hooks.slack.com' ||
        !webhook.pathname.startsWith('/services/') ||
        !['http:', 'https:'].includes(link.protocol)) {
      return res.status(503).json({ error: 'Slack sharing settings are invalid.' });
    }

    const response = await fetch(webhook, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: `Open saved insight in DataSphere: ${link.href}`,
        unfurl_links: false,
        unfurl_media: false,
        blocks: [
          { type: 'section', text: { type: 'plain_text', text: insight.title } },
          { type: 'section', text: { type: 'mrkdwn', text: `<${link.href}|Open in DataSphere>` } },
        ],
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      return res.status(502).json({ error: 'Slack could not accept the message.' });
    }
    return res.json({ shared: true });
  } catch {
    return res.status(502).json({ error: 'Could not share to Slack. Check the channel before retrying.' });
  }
};
