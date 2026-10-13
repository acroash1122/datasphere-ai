import re
import torch
from typing import Optional
from model_loader import load_model
from utils.schema_formatter import format_schema_as_ddl


# ── SQL Post-Processor ────────────────────────────────────────────────────────
# Ported from NL2SQL.ipynb (cell-30).
# Fixes the most common model error: aggregate functions used in WHERE instead of HAVING.

def refine_sql(sql_query: str) -> str:
    """
    Fix common LLM Text-to-SQL errors:
    1. Moves aggregate functions (SUM, AVG, COUNT, MIN, MAX) from WHERE → HAVING.
    2. Infers GROUP BY if HAVING is needed but GROUP BY is absent.
    3. Strips markdown fences and extra whitespace.
    """
    # Strip markdown fences if model wrapped the output
    sql = sql_query.strip()
    if sql.startswith('```'):
        sql = sql.split('\n', 1)[-1].rsplit('```', 1)[0].strip()

    # Collapse whitespace / newlines
    sql = ' '.join(sql.replace('\n', ' ').split())

    # Pattern: WHERE <AGG_FUNC>(...) <op> <value>
    agg_pattern = r"WHERE\s+((?:SUM|COUNT|AVG|MIN|MAX)\s*\(.*?\)\s*[<>=!]+\s*[\d.]+)"
    match = re.search(agg_pattern, sql, re.IGNORECASE)

    if match:
        condition = match.group(1)
        # Remove the invalid WHERE clause
        sql = re.sub(agg_pattern, '', sql, flags=re.IGNORECASE)

        if 'GROUP BY' in sql.upper():
            # Append HAVING after GROUP BY clause (before ORDER BY / LIMIT / end)
            sql = re.sub(
                r'(GROUP BY\s+[\w\s,\.]+?)(?=\s+ORDER BY|\s+LIMIT|;|$)',
                rf'\1 HAVING {condition}',
                sql, flags=re.IGNORECASE
            )
        else:
            # Infer GROUP BY from the first non-aggregate SELECT column
            select_match = re.search(r'SELECT\s+(.*?)\s+FROM', sql, re.IGNORECASE)
            group_col = '1'
            if select_match:
                for col in select_match.group(1).split(','):
                    if '(' not in col:
                        group_col = col.strip()
                        break
            insert_at = re.search(r'(ORDER BY|LIMIT|;|$)', sql, re.IGNORECASE)
            pos = insert_at.start() if insert_at else len(sql)
            sql = sql[:pos] + f' GROUP BY {group_col} HAVING {condition} ' + sql[pos:]

    # Final cleanup
    sql = ' '.join(sql.split()).replace(' ;', ';')
    if sql and not sql.endswith(';'):
        sql += ';'
    return sql


# ── SQL Generator ─────────────────────────────────────────────────────────────

def generate_sql(user_prompt: str, schema_json: dict, plan: Optional[dict] = None) -> str:
    tokenizer, model = load_model()

    # Use DDL format — matches training data format from NL2SQL.ipynb
    schema_ddl = format_schema_as_ddl(schema_json)

    # Optional: inject planner's step list as additional context
    plan_section = ''
    if plan:
        steps = plan.get('plan_steps', [])
        if steps:
            formatted = '\n'.join(f'  {i+1}. {s}' for i, s in enumerate(steps))
            plan_section = f'\nQuery Plan (follow these steps):\n{formatted}\n'

    # Prompt format matches the system+user message structure used during fine-tuning
    prompt = (
        "You are DataSphere Text-to-SQL model.\n"
        "Generate only one PostgreSQL SELECT query.\n"
        "Return only SQL. No explanation.\n"
        "\n"
        "Rules:\n"
        "- Use only tables and columns from the schema.\n"
        "- If the question contains \"by <column>\", use GROUP BY that column.\n"
        "- If the question asks for total, use SUM().\n"
        "- If the question asks for average, use AVG().\n"
        "- If the question asks for count, use COUNT().\n"
        "- Use HAVING (not WHERE) for filtering aggregate results.\n"
        "- Do not use INSERT, UPDATE, DELETE, DROP, ALTER, CREATE, or TRUNCATE.\n"
        f"{plan_section}"
        f"\nQuestion: {user_prompt}\n"
        f"\nSchema:\n{schema_ddl}\n"
        "\nSQL:\n"
    )

    inputs = tokenizer(prompt, return_tensors='pt').to(model.device)

    with torch.no_grad():
        outputs = model.generate(
            **inputs,
            max_new_tokens=160,
            do_sample=False,
            pad_token_id=tokenizer.eos_token_id,
        )

    generated_tokens = outputs[0][inputs['input_ids'].shape[-1]:]
    raw_sql = tokenizer.decode(generated_tokens, skip_special_tokens=True)

    return refine_sql(raw_sql)
