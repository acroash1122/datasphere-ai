// Never log Axios errors/configs wholesale: they contain the internal service key
// and schema metadata. Preserve status, endpoint and safe FastAPI error details.
const knownDetails = new Set(['Not Found', 'Method Not Allowed', 'Unauthorized service call']);
const knownFields = new Set(['body', 'tables', 'columns', 'name', 'type', 'nullable',
  'is_primary_key', 'is_foreign_key', 'references_table', 'references_column', 'references_schema']);
const knownValidationTypes = new Set(['missing', 'extra_forbidden', 'list_type', 'dict_type',
  'string_type', 'string_too_long', 'string_too_short', 'bool_type', 'too_long', 'json_invalid', 'model_type']);
const invalidResponses = new Set(['Invalid recommendations', 'Invalid recommendation', 'Invalid reference', 'Invalid relationship']);

function safeResponseBody(data) {
  if (knownDetails.has(data?.detail)) return { detail: data.detail };
  if (Array.isArray(data?.detail)) return { detail: data.detail.slice(0, 12).map(issue => ({
    type: knownValidationTypes.has(issue?.type) ? issue.type : 'validation_error',
    loc: Array.isArray(issue?.loc) ? issue.loc.slice(0, 8).map(part =>
      knownFields.has(part) || (Number.isInteger(part) && part >= 0 && part <= 1600) ? part : '[field]') : [],
    // Deliberately omit `input`, `ctx`, raw messages and arbitrary field names.
  })) };
  return { omitted: true };
}

function recommendationFailure(err) {
  const upstreamStatus = Number.isInteger(err.response?.status) ? err.response.status : null;
  let status = 503, code = 'RECOMMENDATIONS_UNAVAILABLE';
  let message = 'Suggestions are temporarily unavailable. You can still write your own question.';
  if (upstreamStatus === 404 || upstreamStatus === 405) {
    status = 502; code = 'AI_RECOMMENDATIONS_ROUTE_MISSING';
    message = 'The AI service does not support recommendations. Restart the AI service with the current application code, then retry.';
  } else if (upstreamStatus === 401 || upstreamStatus === 403) {
    status = 502; code = 'AI_SERVICE_AUTH_FAILED';
    message = 'The backend could not authenticate with the AI service. Check the service configuration.';
  } else if (upstreamStatus !== null && upstreamStatus >= 400 && upstreamStatus < 500 && upstreamStatus !== 429) {
    status = 502; code = 'AI_RECOMMENDATIONS_REQUEST_REJECTED';
    message = 'The AI service rejected the recommendation schema context. Check that the backend and AI service versions match.';
  } else if (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT') {
    status = 504; code = 'AI_RECOMMENDATIONS_TIMEOUT';
    message = 'The AI service took too long to return suggestions. Retry suggestions.';
  } else if (!err.response && invalidResponses.has(err.message)) {
    status = 502; code = 'AI_RECOMMENDATIONS_RESPONSE_INVALID';
    message = 'The AI service returned an invalid recommendation response. Check service compatibility and retry.';
  } else if (upstreamStatus !== null || ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN'].includes(err.code)) {
    code = 'AI_SERVICE_UNAVAILABLE';
    message = 'The AI service is unavailable. Start or restart it, then retry suggestions.';
  }
  const knownCodes = new Set(['ERR_BAD_REQUEST', 'ERR_BAD_RESPONSE', 'ECONNREFUSED', 'ECONNRESET',
    'ENOTFOUND', 'EAI_AGAIN', 'ECONNABORTED', 'ETIMEDOUT', 'ERR_INVALID_URL']);
  const diagnostics = {
    exceptionName: ['AxiosError', 'Error', 'TypeError'].includes(err.name) ? err.name : 'Error',
    code: knownCodes.has(err.code) ? err.code : 'RECOMMENDATIONS_FAILED',
    failureCode: code,
    ...(upstreamStatus !== null ? { upstreamStatus, upstreamMethod: 'POST', upstreamEndpoint: '/recommendations',
      upstreamBody: safeResponseBody(err.response.data) } : {}),
    ...(!err.response && invalidResponses.has(err.message) ? { validationFailure: err.message } : {}),
  };
  return { status, code, message, diagnostics };
}

module.exports = { recommendationFailure };
