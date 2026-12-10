const axios  = require('axios');
const crypto = require('crypto');
const { readMongoTimingHeader } = require('./mongoTiming');

// A CPU-only model answer can take a minute; stay slow instead of turning into
// a 502 (plan 0.3, API_CONTRACT.md §4).
const DEFAULT_TIMEOUT_MS = 180000;

function timeoutMs() {
  const configured = Number(process.env.AI_TIMEOUT_MS);
  return Number.isSafeInteger(configured) && configured > 0 ? configured : DEFAULT_TIMEOUT_MS;
}

// Internal readiness is proxied through authenticated Node routes. Never expose
// service keys, model paths or raw model-loading exceptions to the browser.
async function getModelStatus() {
  try {
    const response = await axios.get(`${process.env.AI_SERVICE_URL}/ready`, {
      headers: { 'x-service-key': process.env.AI_SERVICE_SECRET }, timeout: 5000,
      validateStatus: code => code === 200 || code === 503,
    });
    const state = response.data?.state;
    if (!['ready', 'loading', 'error'].includes(state) || (state === 'ready' && response.data.model_loaded !== true)) {
      throw new Error('Invalid readiness response');
    }
    return {
      state, model_loaded: state === 'ready' && response.data.model_loaded === true,
      device: ['cpu', 'cuda'].includes(response.data.device) ? response.data.device : null,
      message: state === 'ready' ? 'AI model ready.' : state === 'loading'
        ? 'The AI model is loading. Please wait before asking a question.'
        : 'The AI model could not load. Check the AI service logs and restart it.',
    };
  } catch {
    return { state: 'unavailable', model_loaded: false, device: null,
      message: 'Cannot reach the AI readiness service. Start or restart the AI service.' };
  }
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
  if (opts.conversationContext?.length) body.conversation_context = opts.conversationContext;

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

async function getRecommendations(metadata) {
  const response = await axios.post(`${process.env.AI_SERVICE_URL}/recommendations`, metadata, {
    headers: { 'x-service-key': process.env.AI_SERVICE_SECRET },
    timeout: 12000,
    maxContentLength: 32768,
    maxBodyLength: 512000,
  });
  return response.data;
}

async function planMongoQuery(question, collections, traceId, opts = {}) {
  const words = new Set(question.toLowerCase().match(/[a-z0-9_]+/g) ?? []);
  const namedCollections = opts.collectionName
    ? collections.filter(({ name }) => name === opts.collectionName)
    : collections.filter(({ name }) => words.has(name.toLowerCase()));
  const selectedCollections = (namedCollections.length === 1 ? namedCollections : collections).slice(0, 25);
  try {
    const response = await axios.post(
      `${process.env.AI_SERVICE_URL}/mongo/plan`,
      { question, collections: selectedCollections },
      {
        headers: {
          'x-service-key': process.env.AI_SERVICE_SECRET,
          'X-Trace-Id': traceId,
        },
        timeout: timeoutMs(),
      },
    );
    const timings = readMongoTimingHeader(response.headers);
    if (timings) opts.onTiming?.(timings);
    return response.data?.plan;
  } catch (err) {
    const timings = readMongoTimingHeader(err.response?.headers);
    if (timings) opts.onTiming?.(timings);
    throw err;
  }
}

module.exports = { callAIPipeline, getModelStatus, timeoutMs, DEFAULT_TIMEOUT_MS, getRecommendations, planMongoQuery };
