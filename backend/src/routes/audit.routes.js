const express               = require('express');
const auth                  = require('../middleware/auth.middleware');
const { requirePermission } = require('../middleware/rbac.middleware');
const ctrl                  = require('../controllers/audit.controller');
const router                = express.Router();

// Audit log viewer API (plan 6.5 / Phase 4, UC-9.5). Admin only, workspace-scoped.
router.use(auth, requirePermission('audit:view'));

// GET /api/audit/export.csv?<filters> — same filters as the list, as a CSV attachment
router.get('/export.csv', ctrl.exportCsv);

// GET /api/audit/trace/:traceId — the full journey of one question (id ASC)
router.get('/trace/:traceId', ctrl.getTrace);

// GET /api/audit?event_type=&severity=&user_id=&from=&to=&trace_id=&page=&limit=
router.get('/', ctrl.listEvents);

module.exports = router;
