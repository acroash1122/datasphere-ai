# AI intent interpretation temporarily disabled

User decision: use rule-based intent while deferring AI interpretation because of latency.

- Set the local `ai-pipeline/.env` value to `HYBRID_INTENT=off`, preserving all other settings.
- Changed the code default and `.env.example` to off; model interpretation now requires explicit opt-in.
- Kept the hybrid implementation available for later re-enablement with `HYBRID_INTENT=on`.
- Disabled mode performs no intent-model call or model-directed schema expansion, including
  the reported "Find students who have never enrolled in any course" question.
- Preserved deterministic simple-aggregate guidance/repair, SQL safety validation, query time
  budgets, busy handling and existing read-only execution safeguards. Qwen still generates SQL.
- Added rule-only diagnostics (`AI_INTENT_DISABLED`, zero interpretation calls) without new
  API statuses or backend/frontend changes.

Verification from ai-pipeline:

```powershell
.\venv\Scripts\python.exe -m pytest tests -q --junitxml=../reports/hybrid-intent-20261022/intent-disabled-tests.xml
```

**492 tests passed.** Tests use mocked inference and synthetic schema metadata, and verify
default-off behavior, no intent call for the reported absence query and complex aggregation,
the retained student-query repair, write blocking and explicit future re-enablement. This
does not claim live Qwen accuracy or latency for complex requests using only rules.

Restart the existing AI service once to apply the changed environment and code. The service
was not restarted by this work. An explicitly set PowerShell environment variable overrides
dotenv; set `$env:HYBRID_INTENT = "off"` before restarting if necessary. Backend restart is
not required for this change.
