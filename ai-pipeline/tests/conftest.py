import os
import sys

import pytest

# Make the ai-pipeline modules (validator, graph, agents, ...) importable from tests.
AI_PIPELINE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if AI_PIPELINE_DIR not in sys.path:
    sys.path.insert(0, AI_PIPELINE_DIR)

# Test env, set before main.py runs load_dotenv(). Existing env vars win over .env,
# so the user's real keys / fallback settings in .env never reach a test.
os.environ['MODEL_PRELOAD'] = 'false'
os.environ['LLM_FALLBACK'] = 'off'
os.environ['OPENAI_API_KEY'] = ''
os.environ['API_SECRET_KEY'] = 'test-service-key'
os.environ['INTERNAL_SERVICE_KEY'] = ''
# Existing suites exercise the legacy baseline contract. Hybrid tests explicitly
# enable the feature and mock its model; never load weights from an old test.
os.environ['HYBRID_INTENT'] = 'off'
os.environ.pop('LLM_CACHE_FILE', None)


@pytest.fixture(autouse=True)
def _never_load_real_weights(monkeypatch):
    """Fail closed: no test may pull the real Qwen weights (7.7 GB RAM, shared machine).
    Tests that need the loader install their own fakes on top of this."""
    import model_loader

    def _blocked():
        raise AssertionError('test tried to load real HF classes')
    monkeypatch.setattr(model_loader, '_hf_classes', _blocked)
