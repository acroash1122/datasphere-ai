from fastapi import FastAPI, HTTPException, Header
from pydantic import BaseModel
from typing import Optional
import os
from dotenv import load_dotenv
from graph import run_pipeline
from contextlib import asynccontextmanager
from model_loader import load_model

load_dotenv()

@asynccontextmanager
async def lifespan(app: FastAPI):
    print("Loading Qwen Text-to-SQL model into memory...")
    load_model()
    print("Model loaded successfully.")
    yield

app = FastAPI(title='DataSphere AI Pipeline', version='1.0.0', lifespan=lifespan)

# ── Request / Response Models ────────────────────────────
class QueryRequest(BaseModel):
    user_prompt:   str
    schema_json:   dict           # Passed from backend (cached schema)
    connection_id: str

class QueryResponse(BaseModel):
    status:          str          # 'APPROVED' | 'CLARIFY' | 'ERROR'
    intent:          Optional[dict] = None
    plan:            Optional[dict] = None
    sql_query:       Optional[str]  = None
    reasoning_trace: Optional[list] = None
    clarify_message: Optional[str]  = None
    error:           Optional[str]  = None

# ── Internal auth guard ───────────────────────────────────
def verify_service_key(x_service_key: str = Header(...)):
    if x_service_key != os.getenv('API_SECRET_KEY'):
        raise HTTPException(status_code=401, detail='Unauthorized service call')

# ── Main pipeline endpoint ────────────────────────────────
@app.post('/pipeline/run', response_model=QueryResponse)
async def run_query_pipeline(request: QueryRequest,
                             x_service_key: str = Header(...)):
    verify_service_key(x_service_key)
    result = await run_pipeline(
        user_prompt=request.user_prompt,
        schema_json=request.schema_json,
    )
    return result

@app.get('/health')
async def health():  return {'status': 'ok'}
