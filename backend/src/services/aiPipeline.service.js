const axios  = require('axios');
const crypto = require('crypto');

// A CPU-only model answer can take a minute; stay slow instead of turning into
// a 502 (plan 0.3, API_CONTRACT.md §4).
const DEFAULT_TIMEOUT_MS = 90000;

function timeoutMs() {
  return parseInt(process.env.AI_TIMEOUT_MS, 10) || DEFAULT_TIMEOUT_MS;
}

/**
 * Calls the FastAPI AI Pipeline microservice (POST /pipeline/run)
 * @param {string} userPrompt   - The user's natural language question
 * @param {object} schemaJson   - The cached schema JSON from SchemaCache
 * @param {string} connectionId - The connection UUID
 * @param {object} [opts]
 * @param {string} [opts.traceId]  - Trace ID sent as X-Trace-Id (generated if omitted)
 * @param {object} [opts.synonyms] - Optional {"revenue": "orders.total"} hints
 * @returns {object} AI pipeline result (API_CONTRACT.md §4)
 */
async function callAIPipeline(userPrompt, schemaJson, connectionId, opts = {}) {
  const traceId = opts.traceId || crypto.randomUUID();
  const body = {
    user_prompt:   userPrompt,
    schema_json:   schemaJson,
    connection_id: connectionId,
  };
  if (opts.synonyms) body.synonyms = opts.synonyms;

  const response = await axios.post(
    `${process.env.AI_SERVICE_URL}/pipeline/run`,
    body,
    {
      headers: {
        'x-service-key': process.env.AI_SERVICE_SECRET,
        'X-Trace-Id':    traceId,
      },
      timeout: timeoutMs(),
    }
  );
  return response.data;
}

module.exports = { callAIPipeline, timeoutMs, DEFAULT_TIMEOUT_MS };
