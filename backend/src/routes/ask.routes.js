const express                = require('express');
const { body }               = require('express-validator');
const auth                   = require('../middleware/auth.middleware');
const { requirePermission }  = require('../middleware/rbac.middleware');
const { loadConnectionFrom } = require('../middleware/loadConnection');
const ctrl                   = require('../controllers/ask.controller');
const router                 = express.Router();

// Mounted at /api. Replaces the interim POST /api/query/run.
router.use(['/ask', '/queries'], auth);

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
// trace's VALIDATED audit event in the caller's workspace.
router.post('/queries/:traceId/rerun',
  requirePermission('insights:view'),
  ctrl.rerun
);

module.exports = router;
