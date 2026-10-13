import os
import time
import threading
from pathlib import Path

import torch

# ── Model Loader ──────────────────────────────────────────────────────────────
# Loads Qwen2.5-Coder + the fine-tuned LoRA adapter once per process.
#   GPU: 4-bit bitsandbytes load, adapter kept separate (merging into 4-bit is lossy).
#   CPU: base model in MODEL_DTYPE (bfloat16 by default), adapter merged once at
#        startup with merge_and_unload() so each request skips the LoRA overhead.
# Load errors are captured in get_status() instead of crashing the import.
#
# Env vars (all optional):
#   BASE_MODEL_NAME  Hugging Face id of the base model
#   ADAPTER_PATH     LoRA checkpoint dir (relative paths resolve against ai-pipeline/)
#   MODEL_DEVICE     'auto' | 'cpu' | 'cuda'
#   MODEL_DTYPE      CPU dtype: 'bfloat16' (~3 GB RAM) | 'float32' (~6 GB RAM)
#   TORCH_THREADS    CPU thread count for torch (defaults to torch's own choice)

DEFAULT_BASE_MODEL   = "Qwen/Qwen2.5-Coder-1.5B-Instruct"
DEFAULT_ADAPTER_PATH = "./output/checkpoint-875"
CPU_DTYPES           = {"bfloat16": torch.bfloat16, "float32": torch.float32}

PIPELINE_DIR = Path(__file__).parent

tokenizer = None
model = None

_lock = threading.Lock()
_status = {
    "model_loaded": False,
    "device":       None,
    "dtype":        None,
    "adapter_path": None,
    "load_seconds": None,
    "error":        None,
}


# ── Config helpers ────────────────────────────────────────────────────────────

def _base_model_name() -> str:
    return os.getenv("BASE_MODEL_NAME") or DEFAULT_BASE_MODEL


def _adapter_path() -> str:
    path = Path(os.getenv("ADAPTER_PATH") or DEFAULT_ADAPTER_PATH)
    if not path.is_absolute():
        path = PIPELINE_DIR / path
    return str(path.resolve())


def resolve_device() -> str:
    """'cuda' when requested/auto and available, otherwise 'cpu'."""
    requested = (os.getenv("MODEL_DEVICE") or "auto").strip().lower()
    cuda_ok = torch.cuda.is_available()
    if requested == "cpu":
        return "cpu"
    if requested == "cuda" and not cuda_ok:
        print("[model_loader] MODEL_DEVICE=cuda but CUDA is not available -- falling back to CPU")
    return "cuda" if cuda_ok else "cpu"


def _cpu_dtype_name() -> str:
    name = (os.getenv("MODEL_DTYPE") or "bfloat16").strip().lower()
    if name not in CPU_DTYPES:
        print(f"[model_loader] Unsupported MODEL_DTYPE '{name}' -- using bfloat16")
        name = "bfloat16"
    return name


def _configure_cpu_threads():
    threads = os.getenv("TORCH_THREADS")
    if threads:
        try:
            torch.set_num_threads(max(1, int(threads)))
        except ValueError:
            print(f"[model_loader] Ignoring invalid TORCH_THREADS '{threads}'")


# ── Device-specific loaders ───────────────────────────────────────────────────

def _hf_classes():
    """Single import point for the heavy HF classes (tests replace this hook)."""
    from transformers import AutoModelForCausalLM, AutoTokenizer
    from peft import PeftModel
    return AutoModelForCausalLM, AutoTokenizer, PeftModel


def _load_gpu(base_name: str, adapter_path: str):
    AutoModelForCausalLM, _, PeftModel = _hf_classes()

    try:
        # Imported lazily: CPU-only installs do not ship bitsandbytes
        from transformers import BitsAndBytesConfig
        import bitsandbytes  # noqa: F401
    except ImportError:
        # No bitsandbytes on this GPU box: a 1.5B model fits in fp16 anyway
        base = AutoModelForCausalLM.from_pretrained(
            base_name, dtype=torch.float16, device_map="auto", low_cpu_mem_usage=True
        )
        merged = PeftModel.from_pretrained(base, adapter_path).merge_and_unload()
        return merged, "float16"

    bnb_config = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_compute_dtype=torch.float16,
        bnb_4bit_use_double_quant=True,
        bnb_4bit_quant_type="nf4"
    )
    base = AutoModelForCausalLM.from_pretrained(
        base_name, quantization_config=bnb_config, device_map="auto"
    )
    return PeftModel.from_pretrained(base, adapter_path), "4bit-nf4"


def _load_cpu(base_name: str, adapter_path: str):
    AutoModelForCausalLM, _, PeftModel = _hf_classes()

    _configure_cpu_threads()
    dtype_name = _cpu_dtype_name()
    base = AutoModelForCausalLM.from_pretrained(
        base_name, dtype=CPU_DTYPES[dtype_name], low_cpu_mem_usage=True
    )
    merged = PeftModel.from_pretrained(base, adapter_path).merge_and_unload()
    return merged, dtype_name


def _load_tokenizer(adapter_path: str, base_name: str):
    _, AutoTokenizer, _ = _hf_classes()

    # The adapter dir carries the exact tokenizer + chat template used in training
    try:
        tok = AutoTokenizer.from_pretrained(adapter_path)
    except Exception as e:
        print(f"[model_loader] Adapter tokenizer unavailable ({e}) -- using base tokenizer")
        tok = AutoTokenizer.from_pretrained(base_name)
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token
    return tok


# ── Public API ────────────────────────────────────────────────────────────────

def load_model():
    """
    Returns (tokenizer, model), loading them on first call.
    Raises RuntimeError if loading fails; the failure is cached in get_status()
    so later requests fail fast instead of re-trying a multi-minute load.
    """
    global tokenizer, model

    if model is not None:
        return tokenizer, model
    if _status["error"]:
        raise RuntimeError(f"Model failed to load: {_status['error']}")

    with _lock:
        if model is not None:
            return tokenizer, model
        if _status["error"]:
            raise RuntimeError(f"Model failed to load: {_status['error']}")

        base_name    = _base_model_name()
        adapter_path = _adapter_path()
        device       = resolve_device()
        _status.update(device=device, adapter_path=adapter_path)

        started = time.perf_counter()
        try:
            if not Path(adapter_path).is_dir():
                raise FileNotFoundError(f"Adapter directory not found: {adapter_path}")

            tok = _load_tokenizer(adapter_path, base_name)
            if device == "cuda":
                mdl, dtype_name = _load_gpu(base_name, adapter_path)
            else:
                mdl, dtype_name = _load_cpu(base_name, adapter_path)
            mdl.eval()
        except Exception as e:
            _status["error"] = f"{type(e).__name__}: {e}"
            print(f"[model_loader] Load failed on {device}: {_status['error']}")
            raise RuntimeError(f"Model failed to load: {_status['error']}") from e

        tokenizer, model = tok, mdl
        _status.update(
            model_loaded=True,
            dtype=dtype_name,
            load_seconds=round(time.perf_counter() - started, 2),
            error=None,
        )
        print(f"[model_loader] Loaded {base_name} + adapter on {device} "
              f"({dtype_name}) in {_status['load_seconds']}s")
        return tokenizer, model


def try_load_model() -> bool:
    """Startup helper: loads the model, never raises. Check get_status() for errors."""
    try:
        load_model()
        return True
    except Exception:
        return False


def get_status() -> dict:
    """Snapshot for GET /health. Device is reported even before the model loads."""
    status = dict(_status)
    if status["device"] is None:
        status["device"] = resolve_device()
    if status["adapter_path"] is None:
        status["adapter_path"] = _adapter_path()
    return status
