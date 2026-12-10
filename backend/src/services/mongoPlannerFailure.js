// Map only reliable transport/service signals. Never return raw Axios details.
function mongoPlannerFailure(error) {
  const upstreamStatus = error?.response?.status;
  if (['ECONNABORTED', 'ETIMEDOUT'].includes(error?.code) || upstreamStatus === 504) {
    return { category: 'timeout', upstreamStatus, httpStatus: 504,
      message: 'MongoDB question planning took too long. Try a more specific question.' };
  }
  if (upstreamStatus === 503 && error?.response?.data?.detail === 'The AI model is busy.') {
    return { category: 'model_busy', upstreamStatus, httpStatus: 503,
      message: 'The AI model is busy with another question. Please try again shortly.' };
  }
  const category = [401, 403].includes(upstreamStatus) ? 'auth_configuration'
    : ['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH'].includes(error?.code) ? 'service_unreachable'
      : 'upstream_error';
  return { category, upstreamStatus, httpStatus: 503,
    message: 'The MongoDB planner is unavailable. Please try again shortly or ask your administrator to check the AI service.' };
}
module.exports = { mongoPlannerFailure };
