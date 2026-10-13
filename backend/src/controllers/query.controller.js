const axios                = require('axios');
const { validationResult } = require('express-validator');
const SchemaCache          = require('../models/SchemaCache');
const DatabaseConnection   = require('../models/DatabaseConnection');

// POST /api/query/run
exports.runQuery = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({ error: errors.array()[0].msg });
  }
  try {
    const { user_prompt, connection_id } = req.body;
    const userId = req.user.id;

    // 1. Verify user owns this connection
    const connection = await DatabaseConnection.findOne({
      where: { id: connection_id, created_by: userId }
    });
    if (!connection) {
      return res.status(404).json({ error: 'Connection not found or access denied.' });
    }

    // 2. Load cached schema for AI context
    const cache = await SchemaCache.findOne({ where: { connection_id } });
    if (!cache) {
      return res.status(400).json({ error: 'Schema not extracted yet. Re-open your connection.' });
    }

    // 3. Call AI microservice
    let aiResponse;
    try {
      const response = await axios.post(
        `${process.env.AI_SERVICE_URL}/pipeline/run`,
        {
          user_prompt,
          schema_json:   cache.schema_json,
          connection_id,
        },
        {
          headers: { 'x-service-key': process.env.AI_SERVICE_SECRET },
          timeout: 30000   // 30 second timeout
        }
      );
      aiResponse = response.data;
    } catch (err) {
      return res.status(502).json({ error: 'AI pipeline unavailable. Try again shortly.' });
    }

    // 4. Handle non-APPROVED responses
    if (aiResponse.status === 'CLARIFY') {
      return res.status(200).json({
        status:          'CLARIFY',
        clarify_message: aiResponse.clarify_message,
      });
    }

    if (aiResponse.status === 'ERROR') {
      return res.status(200).json({
        status:  'ERROR',
        message: aiResponse.error || 'The AI pipeline could not generate a query for this request.',
      });
    }

    // 5. Return generated SQL + reasoning trace
    //    NOTE: SQL is NOT executed in Phase 1 — display only
    return res.status(200).json({
      status:          'APPROVED',
      sql_query:       aiResponse.sql_query,
      reasoning_trace: aiResponse.reasoning_trace,
      intent:          aiResponse.intent,
      message:         'SQL generated. Execution will be enabled in Phase 2.',
    });
  } catch (err) {
    console.error('Query error:', err);
    return res.status(500).json({ error: 'Internal server error processing query.' });
  }
};
