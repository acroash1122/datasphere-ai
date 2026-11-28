"""
Tests for nl2sql_service (chat-template inference) and model_loader (device / error handling).
The real Qwen model is never loaded: load_model and the HF classes are replaced by fakes.
"""
import sys
import types
from pathlib import Path

import pytest
import torch

import model_loader
import nl2sql_service
from nl2sql_service import (
    TRAIN_SYSTEM_PROMPT, build_messages, build_user_content, clean_sql, generate_sql,
)
from utils.schema_formatter import format_schema_as_ddl

REPO_ROOT = Path(__file__).resolve().parents[2]

SCHEMA = {
    "tables": [
        {"name": "customers", "columns": [
            {"name": "id", "type": "integer", "nullable": False, "is_primary_key": True},
            {"name": "city", "type": "text", "nullable": True},
        ]},
        {"name": "orders", "columns": [
            {"name": "id", "type": "integer", "nullable": False, "is_primary_key": True},
            {"name": "customer_id", "type": "integer", "nullable": True, "is_foreign_key": True,
             "references_table": "customers", "references_column": "id"},
            {"name": "total", "type": "numeric", "nullable": True},
        ]},
    ]
}


# ── Fakes ─────────────────────────────────────────────────────────────────────

PROMPT_LEN = 7
NEW_IDS = [101, 102, 103]


class FakeBatch(dict):
    def to(self, device):
        self["moved_to"] = device
        return self


class FakeTokenizer:
    pad_token_id = 0
    eos_token_id = 2

    def __init__(self, completion):
        self.completion = completion
        self.template_calls = []
        self.encode_calls = []
        self.decoded = []

    def apply_chat_template(self, messages, tokenize=True, add_generation_prompt=False, **kw):
        self.template_calls.append({"messages": messages, "tokenize": tokenize,
                                    "add_generation_prompt": add_generation_prompt})
        return "<|im_start|>TEMPLATED<|im_end|>"

    def __call__(self, text, return_tensors=None, **kw):
        self.encode_calls.append({"text": text, **kw})
        return FakeBatch(input_ids=torch.arange(PROMPT_LEN).unsqueeze(0),
                         attention_mask=torch.ones(1, PROMPT_LEN, dtype=torch.long))

    def decode(self, ids, skip_special_tokens=False):
        self.decoded.append(ids.tolist())
        return self.completion


class FakeModel:
    device = "cpu"

    def __init__(self):
        self.generate_kwargs = None

    def generate(self, input_ids=None, attention_mask=None, moved_to=None, **kw):
        self.generate_kwargs = kw
        new = torch.tensor([NEW_IDS])
        return torch.cat([input_ids, new], dim=1)


@pytest.fixture
def fake_llm(monkeypatch):
    # The tests in this file cover the chat-template path; the notebook prompt
    # style (the default) is covered in test_notebook_prompt.py.
    monkeypatch.setenv("PROMPT_STYLE", "chat")

    def _install(completion="SELECT city FROM customers"):
        tok, mdl = FakeTokenizer(completion), FakeModel()
        monkeypatch.setattr(nl2sql_service, "load_model", lambda: (tok, mdl))
        return tok, mdl
    return _install


# ── Prompt format ─────────────────────────────────────────────────────────────

def _training_system_prompt() -> str:
    """Read SYSTEM_PROMPT straight out of the training script so drift fails loudly."""
    src = (REPO_ROOT / "ai-training" / "scripts" / "prepare_spider.py").read_text(encoding="utf-8")
    start = src.index("SYSTEM_PROMPT = (")
    end = src.index(")", start) + 1
    scope = {}
    exec(src[start:end], scope)
    return scope["SYSTEM_PROMPT"]


def test_system_prompt_is_identical_to_training():
    assert TRAIN_SYSTEM_PROMPT == _training_system_prompt()


def test_user_message_matches_training_layout():
    msgs = build_messages("total revenue by city", SCHEMA)
    assert [m["role"] for m in msgs] == ["system", "user"]
    assert msgs[0]["content"] == TRAIN_SYSTEM_PROMPT
    # prepare_spider.py: f"Question: {question}\nSchema:\n{schema}"
    assert msgs[1]["content"] == f"Question: total revenue by city\nSchema:\n{format_schema_as_ddl(SCHEMA)}"
    assert build_user_content("q", "DDL") == "Question: q\nSchema:\nDDL"


def test_prebuilt_ddl_string_is_used_verbatim():
    ddl = "CREATE TABLE orders (id integer, total numeric);"
    assert build_messages("q", ddl)[1]["content"].endswith("Schema:\n" + ddl)


def test_correction_appends_retry_instruction():
    correction = {"previous_sql": "SELECT nme FROM customers", "errors": ["Unknown column 'nme'", "x"]}
    user = build_messages("names", SCHEMA, correction)[1]["content"]
    assert user.startswith("Question: names\nSchema:\n")
    assert user.endswith(
        "\nPrevious SQL: SELECT nme FROM customers"
        "\nIt failed validation: Unknown column 'nme'; x"
        "\nReturn a corrected SQL query."
    )


def test_correction_can_remind_the_model_of_real_schema_without_changing_the_system_prompt():
    messages = build_messages('monthly revenue', SCHEMA, {
        'previous_sql': 'SELECT month FROM months', 'errors': ['Unknown table months'],
        'schema_hint': 'Use only orders. Derive months from orders.order_date.',
    })
    assert messages[0]['content'] == TRAIN_SYSTEM_PROMPT
    assert 'Schema reminder: Use only orders.' in messages[1]['content']
    assert 'Previous SQL: SELECT month FROM months' in messages[1]['content']


def test_correction_without_previous_sql_is_ignored():
    plain = build_messages("q", SCHEMA)[1]["content"]
    assert build_messages("q", SCHEMA, {"plan_steps": ["a"]})[1]["content"] == plain


# ── generate_sql ──────────────────────────────────────────────────────────────

def test_generate_uses_chat_template_and_decodes_only_new_tokens(fake_llm, monkeypatch):
    monkeypatch.delenv("MAX_NEW_TOKENS", raising=False)
    tok, mdl = fake_llm("SELECT city FROM customers;")
    result = generate_sql("list cities", SCHEMA)

    call = tok.template_calls[0]
    assert call["tokenize"] is False and call["add_generation_prompt"] is True
    assert call["messages"][0] == {"role": "system", "content": TRAIN_SYSTEM_PROMPT}
    assert call["messages"][1]["content"].startswith("Question: list cities\nSchema:\nCREATE TABLE customers")

    # The templated string (not a hand-built prompt) is what gets tokenized
    assert tok.encode_calls[0]["text"] == "<|im_start|>TEMPLATED<|im_end|>"
    assert tok.encode_calls[0]["add_special_tokens"] is False

    assert tok.decoded == [NEW_IDS]                       # prompt tokens are not decoded
    assert mdl.generate_kwargs["do_sample"] is False
    assert mdl.generate_kwargs["max_new_tokens"] == 256
    assert set(result) == {"sql", "latency_ms", "raw", "prompt_style", "repairs"}
    assert result["prompt_style"] == "chat" and result["repairs"] == []
    assert result["sql"] == "SELECT city FROM customers"
    assert result["raw"] == "SELECT city FROM customers;"
    assert isinstance(result["latency_ms"], int)


def test_max_new_tokens_env_override(fake_llm, monkeypatch):
    monkeypatch.setenv("MAX_NEW_TOKENS", "128")
    _, mdl = fake_llm()
    generate_sql("q", SCHEMA)
    assert mdl.generate_kwargs["max_new_tokens"] == 128


def test_generate_passes_correction_into_prompt(fake_llm):
    tok, _ = fake_llm()
    generate_sql("q", SCHEMA, {"previous_sql": "SELECT bad", "errors": ["Syntax error"]})
    assert "It failed validation: Syntax error" in tok.template_calls[0]["messages"][1]["content"]


def test_generate_strips_fences(fake_llm):
    fake_llm("```sql\nSELECT city FROM customers\n```")
    assert generate_sql("q", SCHEMA)["sql"] == "SELECT city FROM customers"


def test_generate_keeps_stacked_destructive_output(fake_llm):
    fake_llm("SELECT * FROM orders; DROP TABLE orders;")
    assert generate_sql("q", SCHEMA)["sql"] == "SELECT * FROM orders; DROP TABLE orders;"


# ── clean_sql ─────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("raw, expected", [
    ("```sql\nSELECT 1\n```", "SELECT 1"),
    ("```\nSELECT 1;\n```", "SELECT 1"),
    ("`SELECT 1`", "SELECT 1"),
    ("SQL: SELECT city FROM customers", "SELECT city FROM customers"),
    ("SQL:\nSELECT city FROM customers;", "SELECT city FROM customers"),
    ("Here is the query:\n```sql\nSELECT city FROM customers;\n```\nThis query lists every city.",
     "SELECT city FROM customers"),
    ("Here is the SQL: SELECT 1", "SELECT 1"),
    ("SELECT city\nFROM customers\nExplanation: picks the city column.", "SELECT city\nFROM customers"),
    ("SELECT city FROM customers;\nThis returns all cities.", "SELECT city FROM customers"),
    ("SELECT city FROM customers; SELECT id FROM customers;", "SELECT city FROM customers"),
    ("SELECT name FROM t WHERE note = 'a;b'", "SELECT name FROM t WHERE note = 'a;b'"),
    # alias lines that start like prose words must survive
    ("SELECT\n  i.quantity * p.price AS revenue,\n  result AS r\nFROM order_items i JOIN products p ON p.id = i.product_id",
     "SELECT\n  i.quantity * p.price AS revenue,\n  result AS r\nFROM order_items i JOIN products p ON p.id = i.product_id"),
    ("SELECT created_at, updated_at FROM orders WHERE status = 'deleted'",
     "SELECT created_at, updated_at FROM orders WHERE status = 'deleted'"),
    ("", ""),
])
def test_clean_sql_cosmetic(raw, expected):
    assert clean_sql(raw) == expected


@pytest.mark.parametrize("raw", [
    "SELECT * FROM orders; DROP TABLE orders;",
    "SELECT 1;\ndelete from orders",
    "SELECT 1; WITH d AS (DELETE FROM orders RETURNING *) SELECT * FROM d",
    "SELECT 1; SET ROLE postgres",
    "SELECT 1;\nYou could then run DROP TABLE orders",
    "DELETE FROM orders",
    "UPDATE orders SET total = 0",
])
def test_clean_sql_preserves_destructive_text_for_validator(raw):
    cleaned = clean_sql(raw)
    assert cleaned == raw.strip()


def test_clean_sql_strips_fences_but_keeps_stacked_destructive():
    assert clean_sql("```sql\nSELECT 1; DROP TABLE orders;\n```") == "SELECT 1; DROP TABLE orders;"


def test_refine_sql_hack_removed():
    assert not hasattr(nl2sql_service, "refine_sql")


# ── model_loader ──────────────────────────────────────────────────────────────

@pytest.fixture
def fresh_loader(monkeypatch):
    monkeypatch.setattr(model_loader, "model", None)
    monkeypatch.setattr(model_loader, "tokenizer", None)
    monkeypatch.setattr(model_loader, "_status", {
        "model_loaded": False, "device": None, "dtype": None,
        "adapter_path": None, "load_seconds": None, "error": None,
    })
    for var in ("MODEL_DEVICE", "MODEL_DTYPE", "ADAPTER_PATH", "BASE_MODEL_NAME", "TORCH_THREADS"):
        monkeypatch.delenv(var, raising=False)

    # Fail closed: a test must never pull real weights (7.7 GB RAM, shared machine)
    def _blocked():
        raise AssertionError("test tried to load real HF classes")
    monkeypatch.setattr(model_loader, "_hf_classes", _blocked)
    return model_loader


def test_status_before_load_reports_device(fresh_loader, monkeypatch):
    monkeypatch.setattr(torch.cuda, "is_available", lambda: False)
    status = fresh_loader.get_status()
    assert set(status) >= {"model_loaded", "device", "dtype", "adapter_path", "load_seconds", "error"}
    assert status["model_loaded"] is False
    assert status["device"] == "cpu"
    assert status["adapter_path"].replace("\\", "/").endswith("output/checkpoint-875")


def test_device_override(fresh_loader, monkeypatch):
    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
    assert fresh_loader.resolve_device() == "cuda"
    monkeypatch.setenv("MODEL_DEVICE", "cpu")
    assert fresh_loader.resolve_device() == "cpu"
    monkeypatch.setattr(torch.cuda, "is_available", lambda: False)
    monkeypatch.setenv("MODEL_DEVICE", "cuda")
    assert fresh_loader.resolve_device() == "cpu"         # falls back instead of crashing


def test_load_error_is_captured(fresh_loader, monkeypatch, tmp_path):
    monkeypatch.setenv("ADAPTER_PATH", str(tmp_path / "missing"))
    monkeypatch.setenv("MODEL_DEVICE", "cpu")
    with pytest.raises(RuntimeError):
        fresh_loader.load_model()
    status = fresh_loader.get_status()
    assert status["model_loaded"] is False
    assert "Adapter directory not found" in status["error"]
    assert fresh_loader.try_load_model() is False         # never raises, fails fast


def test_cpu_branch_loads_dtype_and_merges(fresh_loader, monkeypatch, tmp_path):
    calls = {}

    class FakeAutoModel:
        @staticmethod
        def from_pretrained(name, **kw):
            calls["base"] = (name, kw)
            return "base-model"

    class FakeMerged:
        def eval(self):
            calls["eval"] = True
            return self

    class FakePeft:
        @staticmethod
        def from_pretrained(base, path):
            calls["peft"] = (base, path)
            return types.SimpleNamespace(merge_and_unload=lambda: calls.setdefault("merged", FakeMerged()))

    class FakeAutoTokenizer:
        @staticmethod
        def from_pretrained(path):
            return types.SimpleNamespace(pad_token=None, eos_token="<eos>")

    monkeypatch.setattr(fresh_loader, "_hf_classes", lambda: (FakeAutoModel, FakeAutoTokenizer, FakePeft))
    monkeypatch.setattr(torch.cuda, "is_available", lambda: False)
    monkeypatch.setitem(sys.modules, "bitsandbytes", None)   # import would fail if attempted
    monkeypatch.setenv("ADAPTER_PATH", str(tmp_path))

    tok, mdl = fresh_loader.load_model()

    name, kw = calls["base"]
    assert name == "Qwen/Qwen2.5-Coder-1.5B-Instruct"
    assert kw["dtype"] is torch.bfloat16 and kw["low_cpu_mem_usage"] is True
    assert "quantization_config" not in kw
    assert calls["peft"] == ("base-model", str(tmp_path.resolve()))
    assert mdl is calls["merged"] and calls["eval"] is True
    assert tok.pad_token == "<eos>"
    status = fresh_loader.get_status()
    assert status["model_loaded"] is True and status["device"] == "cpu"
    assert status["dtype"] == "bfloat16" and status["error"] is None

    # second call is cached
    assert fresh_loader.load_model() == (tok, mdl)


def test_cpu_float32_dtype(fresh_loader, monkeypatch, tmp_path):
    seen = {}

    class FakeAutoModel:
        @staticmethod
        def from_pretrained(name, **kw):
            seen.update(kw)
            return "base"

    class FakePeft:
        @staticmethod
        def from_pretrained(base, path):
            return types.SimpleNamespace(merge_and_unload=lambda: types.SimpleNamespace(eval=lambda: None))

    fake_tok = types.SimpleNamespace(
        from_pretrained=lambda p: types.SimpleNamespace(pad_token="<pad>", eos_token="<eos>"))
    monkeypatch.setattr(fresh_loader, "_hf_classes", lambda: (FakeAutoModel, fake_tok, FakePeft))
    monkeypatch.setenv("MODEL_DEVICE", "cpu")
    monkeypatch.setenv("MODEL_DTYPE", "float32")
    monkeypatch.setenv("ADAPTER_PATH", str(tmp_path))

    fresh_loader.load_model()
    assert seen["dtype"] is torch.float32
    assert fresh_loader.get_status()["dtype"] == "float32"
