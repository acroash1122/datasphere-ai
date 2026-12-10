import hmac
import os
import threading
import uuid
import warnings
from contextlib import asynccontextmanager
from typing import Optional, Dict

from dotenv import load_dotenv

load_dotenv()           # real env vars win over .env (override=False)

from fastapi import FastAPI, HTTPException, Header
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, ConfigDict

import llm_fallback
import model_loader
from local_inference import generation_lock, InferenceBusy, InferenceTimeout
from mongo_planner import MongoPlanRequest, propose_mongo_plan
from mongo_timing import MongoPlannerTiming
from pydantic import ValidationError
from graph import run_pipeline
from recommendations import RecommendationRequest, RecommendationResponse, recommend

# ── Startup ──────────────────────────────────────────────
# MODEL_PRELOAD=true (default) starts loading Qwen in a background thread so the
# server answers /health immediately (a CPU load takes ~1-2 min). A load failure
# never crashes the app: /health shows the error and /pipeline/run returns ERROR.

_preload = {'thread': None}
_preload_lock = threading.Lock()


def start_model_loading():
    """One background loader, including when lazy startup is enabled."""
    with _preload_lock:
        status = model_loader.get_status()
        if status.get('model_loaded') or status.get('error'):
            return
        thread = _preload['thread']
        if thread and thread.is_alive():
            return
        thread = threading.Thread(target=model_loader.try_load_model, name='model-preload', daemon=True)
        _preload['thread'] = thread
        thread.start()


def _env_flag(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    return raw.strip().lower() in ('1', 'true', 'yes', 'on')


def _service_keys() -> list:
    return [k for k in (os.getenv('API_SECRET_KEY'), os.getenv('INTERNAL_SERVICE_KEY')) if k]


@asynccontextmanager
async def lifespan(app: FastAPI):
    if not _service_keys():
        print('[main] WARNING: API_SECRET_KEY / INTERNAL_SERVICE_KEY not set; every /pipeline/run call will be rejected.')
    if _env_flag('MODEL_PRELOAD', True):
        print('[main] Preloading the Qwen Text-to-SQL model in the background...')
        start_model_loading()
    else:
        print('[main] MODEL_PRELOAD=false: the model loads on the first /pipeline/run request.')
    yield


app = FastAPI(title='DataSphere AI Pipeline', version='1.1.0', lifespan=lifespan)


# ── Request / Response Models ────────────────────────────
# `schema_json` is the contract's field name; it shadows a deprecated BaseModel
# method, which is harmless here, so that one pydantic warning is silenced.
class ContextTurn(BaseModel):
    model_config = ConfigDict(extra='forbid')
    question: str = Field(max_length=1000)


with warnings.catch_warnings():
    warnings.filterwarnings('ignore', message='Field name "schema_json"')

    class QueryRequest(BaseModel):
        user_prompt:   str
        schema_json:   dict                          # Passed from backend (cached schema)
        connection_id: Optional[str] = None
        synonyms:      Optional[Dict[str, str]] = None   # {"revenue": "orders.total"}
        conversation_context: list[ContextTurn] = Field(default_factory=list, max_length=3)


class QueryResponse(BaseModel):
    status:          str                         # APPROVED | CLARIFY | BLOCKED | FAILED | ERROR
    trace_id:        Optional[str]  = None
    intent:          Optional[dict] = None
    plan:            Optional[dict] = None
    sql_query:       Optional[str]  = None
    validation:      Optional[dict] = None
    attempts:        list = []
    reasoning_trace: list = []
    stages:          list = []
    clarify_message: Optional[str]  = None
    error:           Optional[str]  = None
    error_code:      Optional[str]  = None
    semantic_diagnostics: Optional[dict] = None
    external_calls:  int  = 0
    timings:         dict = {}


# ── Internal auth guard ───────────────────────────────────
def verify_service_key(x_service_key: Optional[str]):
    keys = _service_keys()
    supplied = (x_service_key or '').encode()
    if not supplied or not any(hmac.compare_digest(supplied, k.encode()) for k in keys):
        raise HTTPException(status_code=401, detail='Unauthorized service call')


@app.post('/recommendations', response_model=RecommendationResponse)
async def schema_recommendations(request: RecommendationRequest, x_service_key: Optional[str] = Header(None)):
    verify_service_key(x_service_key)
    return await recommend(request)


def _trace_id(header_value: Optional[str]) -> str:
    value = (header_value or '').strip()
    return value[:64] if value else str(uuid.uuid4())


# ── Main pipeline endpoint ────────────────────────────────
@app.post('/pipeline/run', response_model=QueryResponse)
async def run_query_pipeline(request: QueryRequest,
                             x_service_key: Optional[str] = Header(None),
                             x_trace_id: Optional[str] = Header(None)):
    verify_service_key(x_service_key)
    model_status = model_loader.get_status()
    if model_status.get('error') and not model_status.get('model_loaded'):
        raise HTTPException(status_code=503, detail={'code': 'MODEL_ERROR'})
    thread = _preload['thread']
    if not model_status.get('model_loaded') and thread and thread.is_alive():
        raise HTTPException(status_code=503, detail={'code': 'MODEL_LOADING'})
    trace_id = _trace_id(x_trace_id)
    try:
        kwargs = dict(
            user_prompt=request.user_prompt,
            schema_json=request.schema_json,
            synonyms=request.synonyms,
        )
        if request.conversation_context:
            kwargs['conversation_context'] = [t.model_dump() for t in request.conversation_context]
        result = await run_pipeline(**kwargs)
    except Exception as e:                       # run_pipeline already catches; belt and braces
        result = {'status': 'ERROR', 'error': f'Pipeline failed: {type(e).__name__}'}
    result['trace_id'] = trace_id
    return result


@app.post('/mongo/plan')
def plan_mongo_query(request: MongoPlanRequest, x_service_key: Optional[str] = Header(None),
                    x_trace_id: Optional[str] = Header(None)):
    verify_service_key(x_service_key)
    try:
        trace_id = str(uuid.UUID(x_trace_id))
    except (ValueError, TypeError, AttributeError):
        trace_id = str(uuid.uuid4())
    timing = MongoPlannerTiming(trace_id)
    outcome = 'error'
    try:
        plan = propose_mongo_plan(request, timing=timing)
        outcome = 'planned' if plan else 'no_plan'
        return JSONResponse({'plan': plan.model_dump() if plan else None}, headers=timing.headers())
    except InferenceBusy:
        outcome = 'busy'
        raise HTTPException(status_code=503, detail='The AI model is busy.', headers=timing.headers())
    except InferenceTimeout:
        outcome = 'timeout'
        raise HTTPException(status_code=504, detail='MongoDB planning timed out.', headers=timing.headers())
    except ValidationError:
        outcome = 'invalid_output'
        return JSONResponse({'plan': None}, headers=timing.headers())
    except Exception:
        raise HTTPException(status_code=500, detail='MongoDB planning failed.', headers=timing.headers())
    finally:
        timing.finish(outcome)


@app.get('/health')
async def health():
    status = model_loader.get_status()
    thread = _preload['thread']
    return {
        'status':        'ok',
        'model_loaded':  bool(status.get('model_loaded')),
        'model_loading': bool(thread and thread.is_alive()),
        'device':        status.get('device'),
        'dtype':         status.get('dtype'),
        'load_seconds':  status.get('load_seconds'),
        'model_error':   status.get('error'),
        'llm_fallback':  llm_fallback.mode(),
        'model_backend': 'transformers',
        'generation_busy': generation_lock.locked(),
        'cpu_threads': model_loader.torch.get_num_threads(),
    }


@app.get('/ready')
async def ready(x_service_key: Optional[str] = Header(None)):
    verify_service_key(x_service_key)
    start_model_loading()
    status = model_loader.get_status()
    state = 'ready' if status.get('model_loaded') else 'error' if status.get('error') else 'loading'
    return JSONResponse(status_code=200 if state == 'ready' else 503, content={
        'state': state, 'model_loaded': state == 'ready', 'device': status.get('device'),
    })


if __name__ == '__main__':
    import uvicorn
    uvicorn.run('main:app', host=os.getenv('HOST', '127.0.0.1'), port=int(os.getenv('PORT', '8000')))
