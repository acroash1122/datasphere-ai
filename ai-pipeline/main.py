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
from pydantic import BaseModel

import llm_fallback
import model_loader
from graph import run_pipeline

# ── Startup ──────────────────────────────────────────────
# MODEL_PRELOAD=true (default) starts loading Qwen in a background thread so the
# server answers /health immediately (a CPU load takes ~1-2 min). A load failure
# never crashes the app: /health shows the error and /pipeline/run returns ERROR.

_preload = {'thread': None}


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
        thread = threading.Thread(target=model_loader.try_load_model, name='model-preload', daemon=True)
        thread.start()
        _preload['thread'] = thread
    else:
        print('[main] MODEL_PRELOAD=false: the model loads on the first /pipeline/run request.')
    yield


app = FastAPI(title='DataSphere AI Pipeline', version='1.1.0', lifespan=lifespan)


# ── Request / Response Models ────────────────────────────
# `schema_json` is the contract's field name; it shadows a deprecated BaseModel
# method, which is harmless here, so that one pydantic warning is silenced.
with warnings.catch_warnings():
    warnings.filterwarnings('ignore', message='Field name "schema_json"')

    class QueryRequest(BaseModel):
        user_prompt:   str
        schema_json:   dict                          # Passed from backend (cached schema)
        connection_id: Optional[str] = None
        synonyms:      Optional[Dict[str, str]] = None   # {"revenue": "orders.total"}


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
    external_calls:  int  = 0
    timings:         dict = {}


# ── Internal auth guard ───────────────────────────────────
def verify_service_key(x_service_key: Optional[str]):
    keys = _service_keys()
    supplied = (x_service_key or '').encode()
    if not supplied or not any(hmac.compare_digest(supplied, k.encode()) for k in keys):
        raise HTTPException(status_code=401, detail='Unauthorized service call')


def _trace_id(header_value: Optional[str]) -> str:
    value = (header_value or '').strip()
    return value[:64] if value else str(uuid.uuid4())


# ── Main pipeline endpoint ────────────────────────────────
@app.post('/pipeline/run', response_model=QueryResponse)
async def run_query_pipeline(request: QueryRequest,
                             x_service_key: Optional[str] = Header(None),
                             x_trace_id: Optional[str] = Header(None)):
    verify_service_key(x_service_key)
    trace_id = _trace_id(x_trace_id)
    try:
        result = await run_pipeline(
            user_prompt=request.user_prompt,
            schema_json=request.schema_json,
            synonyms=request.synonyms,
        )
    except Exception as e:                       # run_pipeline already catches; belt and braces
        result = {'status': 'ERROR', 'error': f'Pipeline failed: {type(e).__name__}'}
    result['trace_id'] = trace_id
    return result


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
    }


if __name__ == '__main__':
    import uvicorn
    uvicorn.run('main:app', host=os.getenv('HOST', '127.0.0.1'), port=int(os.getenv('PORT', '8000')))
