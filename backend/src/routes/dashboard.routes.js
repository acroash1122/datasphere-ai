const express = require('express');
const { body, param, validationResult } = require('express-validator');
const { UniqueConstraintError } = require('sequelize');
const auth = require('../middleware/auth.middleware');
const { requirePermission } = require('../middleware/rbac.middleware');
const { Dashboard, DatabaseConnection, SavedInsight, sequelize } = require('../models');

const router = express.Router();
router.use(auth);

const connectionInclude = {
  model: DatabaseConnection, as: 'Connection',
  attributes: ['connection_name', 'db_type', 'status'],
};
const format = (dashboard, connection = dashboard.Connection) => ({
  id: dashboard.id,
  name: dashboard.name,
  connection_id: dashboard.connection_id,
  connection: connection ? {
    name: connection.connection_name,
    type: connection.db_type,
    status: connection.status,
  } : null,
});
const validate = (req, res, next) => {
  const errors = validationResult(req);
  return errors.isEmpty() ? next() : res.status(422).json({ error: errors.array()[0].msg });
};

router.get('/', requirePermission('insights:view'), async (req, res, next) => {
  try {
    const dashboards = await Dashboard.findAll({
      where: { workspace_id: req.user.workspaceId },
      include: [connectionInclude],
      order: [['created_at', 'DESC'], ['id', 'ASC']],
    });
    return res.json({ dashboards: dashboards.map(dashboard => format(dashboard)) });
  } catch (err) {
    return next(err);
  }
});

const canEdit = (board, user) => user.role === 'ROLE_ADMIN'
  || (user.role === 'ROLE_EDITOR' && board.created_by === user.id);

async function chartList(dashboard, transaction) {
  const [charts] = await sequelize.query(`
    SELECT i.id, i.title, i.question, i.trace_id, i.chart_config, d.width
    FROM dashboard_insights d
    JOIN saved_insights i ON i.id = d.insight_id
    WHERE d.dashboard_id = :dashboardId
      AND i.workspace_id = :workspaceId AND i.connection_id = :connectionId
    ORDER BY d.position NULLS LAST, d.created_at, i.id
  `, { transaction, replacements: {
    dashboardId: dashboard.id, workspaceId: dashboard.workspace_id, connectionId: dashboard.connection_id,
  } });
  return charts;
}

router.get('/:id', requirePermission('insights:view'), param('id').isUUID(), validate, async (req, res, next) => {
  try {
    const dashboard = await Dashboard.findOne({
      where: { id: req.params.id, workspace_id: req.user.workspaceId },
      include: [connectionInclude],
    });
    return dashboard
      ? res.json({ dashboard: { ...format(dashboard), can_edit: canEdit(dashboard, req.user), charts: await chartList(dashboard) } })
      : res.status(404).json({ error: 'Dashboard not found.' });
  } catch (err) {
    return next(err);
  }
});

router.post('/', requirePermission('insights:pin'),
  body('name').isString().bail().trim().isLength({ min: 1, max: 120 })
    .withMessage('Enter a dashboard name with 1–120 characters.'),
  body('connection_id').isUUID().withMessage('Choose a database connection.'),
  validate, async (req, res, next) => {
    const { workspaceId, id: userId } = req.user;
    try {
      const dashboard = await sequelize.transaction(async transaction => {
        const connection = await DatabaseConnection.findOne({
          where: { id: req.body.connection_id, workspace_id: workspaceId },
          attributes: ['id', 'connection_name', 'db_type', 'status'],
          transaction, lock: transaction.LOCK.UPDATE,
        });
        if (!connection) return null;
        const created = await Dashboard.create({
          name: req.body.name,
          workspace_id: workspaceId,
          connection_id: connection.id,
          created_by: userId,
        }, { transaction });
        return format(created, connection);
      });
      if (!dashboard) return res.status(404).json({ error: 'Connection not found.' });
      return res.status(201).json({ dashboard });
    } catch (err) {
      if (err instanceof UniqueConstraintError) {
        return res.status(409).json({ error: 'A dashboard with this name already exists in your workspace.' });
      }
      return next(err);
    }
  });

router.post('/:id/charts', requirePermission('insights:pin'),
  param('id').isUUID(), body('insight_id').isUUID().withMessage('Choose a saved insight.'),
  validate, async (req, res, next) => {
    try {
      const result = await sequelize.transaction(async transaction => {
        const board = await Dashboard.findOne({
          where: { id: req.params.id, workspace_id: req.user.workspaceId },
          transaction, lock: transaction.LOCK.UPDATE,
        });
        if (!board) return { status: 404, error: 'Dashboard not found.' };
        if (!canEdit(board, req.user)) return { status: 403, error: 'Only the dashboard owner or an administrator can add charts.' };
        const connection = await DatabaseConnection.findOne({
          where: { id: board.connection_id, workspace_id: req.user.workspaceId },
          attributes: ['id', 'db_type'], transaction, lock: transaction.LOCK.KEY_SHARE,
        });
        if (!connection || !['postgresql', 'mongodb'].includes(connection.db_type)) {
          return { status: 409, error: 'Adding saved charts requires an available PostgreSQL or MongoDB connection.' };
        }
        const insight = await SavedInsight.findOne({
          where: { id: req.body.insight_id, workspace_id: req.user.workspaceId, connection_id: connection.id },
          attributes: ['id'], transaction, lock: transaction.LOCK.KEY_SHARE,
        });
        if (!insight) return { status: 404, error: 'Saved insight not found for this connection.' };
        await sequelize.query(`
          INSERT INTO dashboard_insights (dashboard_id, insight_id) VALUES (:board, :insight)
          ON CONFLICT (dashboard_id, insight_id) DO NOTHING
        `, { replacements: { board: board.id, insight: insight.id }, transaction });
        return { board };
      });
      if (result.error) return res.status(result.status).json({ error: result.error });
      return res.json({ charts: await chartList(result.board) });
    } catch (err) {
      return next(err);
    }
  });

router.delete('/:id/charts/:insightId', requirePermission('insights:pin'),
  param('id').isUUID(), param('insightId').isUUID(), validate, async (req, res, next) => {
    try {
      const result = await sequelize.transaction(async transaction => {
        const board = await Dashboard.findOne({
          where: { id: req.params.id, workspace_id: req.user.workspaceId },
          transaction, lock: transaction.LOCK.UPDATE,
        });
        if (!board) return { status: 404, error: 'Dashboard not found.' };
        if (!canEdit(board, req.user)) return { status: 403, error: 'Only the dashboard owner or an administrator can remove charts.' };

        await sequelize.query(
          'DELETE FROM dashboard_insights WHERE dashboard_id = :id AND insight_id = :insightId',
          { transaction, replacements: { id: board.id, insightId: req.params.insightId } },
        );
        return { charts: await chartList(board, transaction) };
      });
      return result.error ? res.status(result.status).json({ error: result.error }) : res.json(result);
    } catch (err) {
      return next(err);
    }
  });

router.put('/:id/layout', requirePermission('insights:pin'),
  param('id').isUUID(),
  body('layout').isArray({ min: 1 }).withMessage('Provide the dashboard chart layout.').bail()
    .custom(layout => layout.every(item => item && [1, 2].includes(item.width))),
  body('layout.*.id').isUUID(),
  validate, async (req, res, next) => {
    try {
      const result = await sequelize.transaction(async transaction => {
        const board = await Dashboard.findOne({
          where: { id: req.params.id, workspace_id: req.user.workspaceId },
          transaction, lock: transaction.LOCK.UPDATE,
        });
        if (!board) return { status: 404, error: 'Dashboard not found.' };
        if (!canEdit(board, req.user)) return { status: 403, error: 'Only the dashboard owner or an administrator can edit the layout.' };

        const [rows] = await sequelize.query(
          'SELECT insight_id FROM dashboard_insights WHERE dashboard_id = :id FOR UPDATE',
          { transaction, replacements: { id: board.id } },
        );
        const layout = req.body.layout;
        const ids = new Set(layout.map(item => item.id.toLowerCase()));
        if (ids.size !== layout.length || ids.size !== rows.length || rows.some(row => !ids.has(row.insight_id))) {
          return { status: 409, error: 'The dashboard charts have changed. Reload the dashboard before saving.' };
        }

        const positions = layout.map(({ id, width }, position) => ({ id, width, position }));
        await sequelize.query(`
          UPDATE dashboard_insights AS d
          SET position = layout.position, width = layout.width
          FROM jsonb_to_recordset(CAST(:layout AS jsonb)) AS layout(id uuid, width integer, position integer)
          WHERE d.dashboard_id = :id AND d.insight_id = layout.id
        `, { transaction, replacements: { id: board.id, layout: JSON.stringify(positions) } });
        return { charts: await chartList(board, transaction) };
      });
      return result.error ? res.status(result.status).json({ error: result.error }) : res.json(result);
    } catch (err) {
      return next(err);
    }
  });

module.exports = router;
