const express               = require('express');
const { body }              = require('express-validator');
const auth                  = require('../middleware/auth.middleware');
const { requirePermission } = require('../middleware/rbac.middleware');
const ctrl                  = require('../controllers/insight.controller');
const router                = express.Router();

// Saved Insights (plan 6.4, UC-7.5). Workspace-scoped; never stores rows.
router.use(auth);

// GET /api/insights — every role
router.get('/', requirePermission('insights:view'), ctrl.listInsights);

// GET /api/insights/:insightId — every role
router.get('/:insightId', requirePermission('insights:view'), ctrl.getInsight);

// POST /api/insights — Admin + Editor: pin a chart of an approved query
router.post('/',
  requirePermission('insights:pin'),
  body('title').isString().withMessage('Title is required').bail()
    .trim().notEmpty().withMessage('Title is required')
    .isLength({ max: 255 }).withMessage('Title must be at most 255 characters'),
  body('trace_id').isUUID().withMessage('A valid trace_id is required'),
  body('chart_config').custom(ctrl.validateChartConfig),
  ctrl.createInsight
);

// DELETE /api/insights/:insightId — Admin any; Editor only their own
router.delete('/:insightId', requirePermission('insights:pin'), ctrl.deleteInsight);

router.post('/:insightId/share/slack',
  requirePermission('insights:pin'), ctrl.shareToSlack);

module.exports = router;
