const express                = require('express');
const { body }               = require('express-validator');
const auth                   = require('../middleware/auth.middleware');
const { requirePermission }  = require('../middleware/rbac.middleware');
const { loadConnectionFrom } = require('../middleware/loadConnection');
const ctrl                   = require('../controllers/ask.controller');
const aiPipeline             = require('../services/aiPipeline.service');
const router                 = express.Router();

// Mounted at /api. Replaces the interim POST /api/query/run.

// Every /api/ask failure body ({ error }) also carries `message` with the same
// text — including the 401 / 403 / 404 / 422 answered by middleware. The chat
// renders `message`; a 502 without it used to show "An error occurred.".
function mirrorErrorAsMessage(_req, res, next) {
  const json = res.json.bind(res);
  res.json = (body) => {
    const plain = body && typeof body === 'object' && !Array.isArray(body);
    return json(plain && typeof body.error === 'string' && body.message == null
      ? { ...body, message: body.error } : body);
  };
  next();
}
router.use('/ask', mirrorErrorAsMessage);

router.use(['/ask', '/queries'], auth);

router.get('/ai/status', auth, requirePermission('query:ask'), async (_req, res, next) => {
  try { res.json(await aiPipeline.getModelStatus()); } catch (err) { next(err); }
});

// POST /api/ask — Admin + Editor ('query:ask'). Body: { question, connection_id }.
// Any other field (sql, sql_query, ...) is ignored: SQL is never taken from the client.
// The connection must belong to the caller's workspace (404 otherwise).
router.post('/ask',
  requirePermission('query:ask'),
  body('question').isString().withMessage('Question cannot be empty').bail()
    .trim().notEmpty().withMessage('Question cannot be empty')
    .isLength({ max: 2000 }).withMessage('Question must be at most 2000 characters'),
  loadConnectionFrom(req => req.body.connection_id),
  ctrl.ask
);

// POST /api/queries/:traceId/rerun — every role ('insights:view': opening a
// pinned insight). The body is ignored; the approved SQL is read from the
// trace's VALIDATED audit event in the caller's workspace. Without 'query:ask'
// (Viewers) the trace must be pinned as a Saved Insight (else 404).
router.post('/queries/:traceId/rerun',
  requirePermission('insights:view'),
  ctrl.rerun
);

module.exports = router;
