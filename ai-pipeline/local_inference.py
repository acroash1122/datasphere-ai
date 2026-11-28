"""One local generation at a time, including workers finishing after HTTP timeout."""
import threading
import os
import time
from contextlib import contextmanager
from contextvars import ContextVar

generation_lock = threading.Lock()


class InferenceTimeout(TimeoutError):
    pass


class InferenceBusy(RuntimeError):
    pass


def budget_seconds(name, default, maximum):
    try:
        return min(maximum, max(1, int(os.getenv(name, str(default)))))
    except ValueError:
        return default


class InferenceControl:
    def __init__(self, seconds, parent=None):
        self.deadline = min(time.monotonic() + seconds, parent.deadline) if parent else time.monotonic() + seconds
        self.cancelled = parent.cancelled if parent else threading.Event()

    def remaining(self):
        return max(0, self.deadline - time.monotonic())

    def expired(self):
        return self.cancelled.is_set() or self.remaining() <= 0

    def check(self):
        if self.expired():
            raise InferenceTimeout('Local AI generation exceeded its time budget.')


inference_control = ContextVar('inference_control', default=None)


class DeadlineCriteria:
    """HF accepts callable stopping criteria; no transformers import is needed in tests."""
    def __init__(self, control):
        self.control = control

    def __call__(self, input_ids, scores, **kwargs):
        return self.control.expired()


@contextmanager
def generation_slot():
    control = inference_control.get() or InferenceControl(budget_seconds('SQL_TIMEOUT_SECONDS', 60, 120))
    control.check()
    if not generation_lock.acquire(blocking=False):
        raise InferenceBusy('The local AI model is busy finishing another request.')
    try:
        control.check()
        yield control
    finally:
        generation_lock.release()
