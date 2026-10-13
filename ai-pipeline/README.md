# DataSphere AI pipeline (FastAPI)

Turns a plain-English question plus a cached PostgreSQL schema into **validated,
read-only SQL**. The default path makes **zero external API calls**:

```
schema linker (intent) → FK join planner → Qwen2.5-Coder + LoRA (chat template)
  → sqlglot validator → corrector loop (max 3 attempts) → APPROVED | CLARIFY | BLOCKED | FAILED | ERROR
```

An external LLM (OpenAI) is only tried when `LLM_FALLBACK=on`, and only after 3 failed
local attempts. Its answers are cached and capped by `LLM_DAILY_CAP`.

| File | What it does |
|---|---|
| `main.py` | FastAPI app: `GET /health`, `POST /pipeline/run` |
| `graph.py` | LangGraph pipeline + self-correction loop |
| `schema_linker.py` | Deterministic intent extraction + FK join planner (plan step 2.4) |
| `nl2sql_service.py`, `model_loader.py` | Qwen + LoRA load (GPU 4-bit / CPU merged) and generation |
| `agents/generator_agent.py` | Runs generation in a worker thread |
| `validator.py` | M5 SQL validator: read-only check, schema check, row cap |
| `llm_fallback.py` | Optional external LLM fallback (off by default) |

## 1. Setup

Python 3.13 (3.11+ should work). From `ai-pipeline/`:

**Windows (PowerShell)**
```powershell
py -3.13 -m venv venv
.\venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install torch==2.11.0 --index-url https://download.pytorch.org/whl/cpu
pip install -r requirements.txt
Copy-Item .env.example .env      # then edit .env
```

**macOS / Linux**
```bash
python3 -m venv venv && source venv/bin/activate
python -m pip install --upgrade pip
pip install torch==2.11.0 --index-url https://download.pytorch.org/whl/cpu
pip install -r requirements.txt
cp .env.example .env             # then edit .env
```

**NVIDIA GPU:** install the CUDA build of torch 2.11.0 instead of the CPU one, then
`pip install -r requirements-gpu.txt` (adds `bitsandbytes` for the 4-bit load).

### Model files

- The base model `Qwen/Qwen2.5-Coder-1.5B-Instruct` (~3 GB) downloads from Hugging Face
  on the first load and is cached in `~/.cache/huggingface`. After that it works offline.
- The fine-tuned LoRA adapter is **not in git**. Put it at `ai-pipeline/output/checkpoint-875/`
  (or point `ADAPTER_PATH` at it). Download link: _add the Hugging Face Hub / Drive link here_.

### Configuration (`.env`)

| Variable | Default | Notes |
|---|---|---|
| `API_SECRET_KEY` | — | **Required.** Must equal `AI_SERVICE_SECRET` in `backend/.env`. `INTERNAL_SERVICE_KEY` is accepted as an alias. Without a key every `/pipeline/run` call is rejected (401). |
| `BASE_MODEL_NAME` | `Qwen/Qwen2.5-Coder-1.5B-Instruct` | |
| `ADAPTER_PATH` | `./output/checkpoint-875` | Relative to `ai-pipeline/` |
| `MODEL_DEVICE` | `auto` | `auto`, `cpu`, `cuda` (falls back to CPU if no GPU) |
| `MODEL_DTYPE` | `bfloat16` | CPU only: `bfloat16` (~3 GB RAM) or `float32` (~6 GB RAM) |
| `MODEL_PRELOAD` | `true` | Load the model in the background at startup; `false` = on first request |
| `MAX_NEW_TOKENS` | `256` | |
| `LLM_FALLBACK` | `off` | `on` enables the external fallback (needs `OPENAI_API_KEY`) |
| `LLM_DAILY_CAP` | `50` | Max real external calls per UTC day |
| `OPENAI_API_KEY` | empty | Optional |
| `PORT` | `8000` | |

Real environment variables override `.env`.

## 2. Run

```bash
# from ai-pipeline/ with the venv active
uvicorn main:app --host 127.0.0.1 --port 8000
# or: python main.py
```

On a CPU laptop the model takes about 1–2 minutes to load and 10–60 s per question.
The server answers `/health` immediately while the model loads in the background.

```bash
curl http://127.0.0.1:8000/health
# {"status":"ok","model_loaded":true,"model_loading":false,"device":"cpu","dtype":"bfloat16",
#  "load_seconds":84.1,"model_error":null,"llm_fallback":"off","model_backend":"transformers"}
```

If loading fails (e.g. adapter missing), the app keeps running: `/health` shows
`model_error`, and `/pipeline/run` returns `status: "ERROR"` instead of a 500.

`POST /pipeline/run` (normally called by the Node backend, 90 s timeout):

```bash
curl -X POST http://127.0.0.1:8000/pipeline/run \
  -H "Content-Type: application/json" \
  -H "x-service-key: $API_SECRET_KEY" \
  -H "X-Trace-Id: 6f1c2f9e-1111-4c1e-9f00-000000000001" \
  -d '{"user_prompt":"total revenue by city","connection_id":"demo",
       "schema_json":{"tables":[...]}, "synonyms":{"revenue":"orders.total"}}'
```

The response shape (status, trace_id, intent, plan, sql_query, validation, attempts,
reasoning_trace, stages, clarify_message, error, external_calls, timings) is defined in
[`docs/API_CONTRACT.md`](../docs/API_CONTRACT.md) §4.

## 3. Test

No model, GPU, network or database is needed: the generator is mocked and a guard in
`tests/conftest.py` fails any test that tries to load real weights.

```bash
# from the repo root (datasphere-ai/)
ai-pipeline/venv/Scripts/python.exe -m pytest ai-pipeline/tests -q     # Windows
ai-pipeline/venv/bin/python -m pytest ai-pipeline/tests -q             # macOS / Linux

# one module
ai-pipeline/venv/Scripts/python.exe -m pytest ai-pipeline/tests/test_pipeline.py -q
```

| Test file | Covers |
|---|---|
| `test_validator.py` | 30-query destructive set (all BLOCKED), bypass tricks, schema check, row cap |
| `test_schema_linker.py` | Intent extraction, ambiguity, FK join planner |
| `test_nl2sql_service.py` | Chat template, output cleaning, loader device/dtype choice |
| `test_pipeline.py` | Correction loop, BLOCKED never retried, CLARIFY paths, fallback rule, FastAPI endpoints |
