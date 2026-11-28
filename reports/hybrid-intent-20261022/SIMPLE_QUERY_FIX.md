# Student average-marks query regression

The user reported three failed attempts for "Show the top 5 courses by average marks."
The last SQL joined courses/enrollments, used `AVG(T2.marks)`, omitted grades, and did not
project the average. This is a generation failure despite correct schema linking.

Verified causes:

- The simple route did not forward the rule-resolved metric/grouping/ranking as structured
  requirements to generation, unlike complex requests.
- Validator errors listed columns only for the SQL's referenced tables. They did not point
  out that the real marks column belongs to the omitted grades table.
- Repeating the same model prompt/error pattern provided no reliable recovery.

Changes:

- Build a validated interpretation directly from complete single-metric/single-dimension
  rule output, including FK bridge tables, without calling the intent model.
- Send it through both generator prompt styles and the existing semantic SQL checks.
- Identify real metric owners in unknown-column errors; add exact ownership/FK retry hints.
- Add conservative AST repair for this specific class of missing-owner failure. Only a
  unique real column and a unique declared FK may supply the missing table. It adds the
  measure to the projection. Unsafe, ambiguous, filtered, conflicting and complex SQL is
  left untouched. Existing alias quoting is preserved.
- Validate the candidate with normal SQL safety and semantic requirements, then pass it
  through the normal graph validator again. The existing reasoning trace records repairs.

Principal files: `ai-pipeline/simple_aggregate.py`, `graph.py`, `validator.py`,
`nl2sql_service.py`, `tests/test_simple_aggregate.py` and `docs/HYBRID_INTENT.md`.

Commands executed from ai-pipeline:

```powershell
.\venv\Scripts\python.exe -m pytest tests/test_simple_aggregate.py -q
.\venv\Scripts\python.exe -m pytest tests -q --junitxml=../reports/hybrid-intent-20261022/simple-query-fix-tests.xml
```

Results: **21 targeted tests passed; all 473 AI tests passed.** The exact reported SQL is
replayed through the graph with mocked generation; repaired SQL passes both validators and
returns the same rows as the expected query on synthetic in-memory university fixtures.
Negative tests cover stacked writes, extra unknown columns, filters, outer/wrong joins,
conflicting aggregates/limits/order, ambiguous ownership and multiple possible FKs.

The initial targeted run caught a repair alias-quoting error; fixed before the passing run.
Real Qwen was not called, and the live service was not restarted. Existing backend/frontend,
authentication, execution/audit controls and real student records were not changed. Restart
the existing AI service to load this fix before retrying the original prompt.
