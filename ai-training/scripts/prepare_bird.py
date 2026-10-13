import json
from pathlib import Path

RAW_DIR = Path("../data/raw/bird-mini-dev")
OUT_DIR = Path("../data/processed")
OUT_DIR.mkdir(parents=True, exist_ok=True)

SYSTEM_PROMPT = (
    "You are DataSphere Text-to-SQL model. Generate only safe SELECT SQL "
    "using the provided schema. Do not generate INSERT, UPDATE, DELETE, DROP, "
    "ALTER, TRUNCATE, CREATE, or GRANT. Return only SQL."
)


def load_json(path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def build_schema_map(tables_json):
    """Build a db_id -> CREATE TABLE DDL string map from BIRD tables.json."""
    schema_map = {}

    for db in tables_json:
        db_id = db["db_id"]
        table_names = db["table_names_original"]
        column_names = db["column_names_original"]
        column_types = db["column_types"]

        schema_lines = []
        for table_idx, table_name in enumerate(table_names):
            cols = []
            for col_idx, col in enumerate(column_names):
                col_table_idx, col_name = col
                if col_table_idx == table_idx and col_name != "*":
                    col_type = column_types[col_idx]
                    cols.append(f"{col_name} {col_type}")
            schema_lines.append(f"CREATE TABLE {table_name} ({', '.join(cols)});")

        schema_map[db_id] = "\n".join(schema_lines)

    return schema_map


def convert_example(item, schema_map):
    """
    Convert a BIRD example to chat format.
    BIRD examples may include an 'evidence' field (domain knowledge hints)
    that should be appended to the user question for better SQL generation.
    """
    db_id    = item["db_id"]
    question = item["question"]
    sql      = item.get("SQL", item.get("query", ""))
    schema   = schema_map.get(db_id, "")
    evidence = item.get("evidence", "").strip()

    user_content = f"Question: {question}"
    if evidence:
        user_content += f"\nHint: {evidence}"
    user_content += f"\nSchema:\n{schema}"

    return {
        "messages": [
            {"role": "system",    "content": SYSTEM_PROMPT},
            {"role": "user",      "content": user_content},
            {"role": "assistant", "content": sql},
        ]
    }


def write_jsonl(items, path):
    with open(path, "w", encoding="utf-8") as f:
        for item in items:
            f.write(json.dumps(item, ensure_ascii=False) + "\n")


def main():
    # BIRD mini-dev ships as dev.json + dev_tables.json
    dev_path    = RAW_DIR / "dev.json"
    tables_path = RAW_DIR / "dev_tables.json"

    if not dev_path.exists():
        raise FileNotFoundError(f"BIRD dev file not found: {dev_path}")
    if not tables_path.exists():
        raise FileNotFoundError(f"BIRD tables file not found: {tables_path}")

    dev    = load_json(dev_path)
    tables = load_json(tables_path)

    schema_map = build_schema_map(tables)

    # BIRD mini-dev is typically used as validation only; split 90/10 for train/valid
    split = int(len(dev) * 0.9)
    train_examples = [convert_example(item, schema_map) for item in dev[:split]]
    valid_examples = [convert_example(item, schema_map) for item in dev[split:]]

    write_jsonl(train_examples, OUT_DIR / "bird_train.jsonl")
    write_jsonl(valid_examples, OUT_DIR / "bird_valid.jsonl")

    print(f"BIRD: saved {len(train_examples)} training examples -> bird_train.jsonl")
    print(f"BIRD: saved {len(valid_examples)} validation examples -> bird_valid.jsonl")


if __name__ == "__main__":
    main()
