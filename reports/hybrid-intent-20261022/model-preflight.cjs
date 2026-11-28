const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

(async () => {
  const free = os.freemem() / 2**30;
  let health = { reachable: false };
  try {
    const response = await fetch('http://127.0.0.1:8000/health', { signal: AbortSignal.timeout(3000) });
    const body = await response.json();
    health = { reachable: true, model_loaded: body.model_loaded === true,
      device: ['cpu', 'cuda'].includes(body.device) ? body.device : null };
  } catch {}
  const result = {
    status: 'NOT RUN', scope: 'Real-Qwen baseline versus hybrid evaluation',
    blocker: free < 3.5
      ? 'Available RAM is below the budget for a second approximately 3 GiB local Qwen process. The existing user-owned AI service was not restarted or modified.'
      : 'The existing loaded AI service predates the hybrid changes. A separate model evaluation has not been run.',
    free_memory_gib: +free.toFixed(2), total_memory_gib: +(os.totalmem()/2**30).toFixed(2),
    measured_at: new Date().toISOString(), existing_service_health: health, evaluation_model_calls: 0,
  };
  fs.writeFileSync(path.join(__dirname, 'real-model-status.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
})();
