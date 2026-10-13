import json
from pathlib import Path

RAW_DIR = Path("../data/raw/spider/spider_data")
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

            schema_lines.append(
                f"CREATE TABLE {table_name} ({', '.join(cols)});"
            )

        schema_map[db_id] = "\n".join(schema_lines)

    return schema_map

def convert_example(item, schema_map):
    db_id = item["db_id"]
    question = item["question"]
    sql = item["query"]
    schema = schema_map[db_id]

    return {
        "messages": [
            {
                "role": "system",
                "content": SYSTEM_PROMPT
            },
            {
                "role": "user",
                "content": f"Question: {question}\nSchema:\n{schema}"
            },
            {
                "role": "assistant",
                "content": sql
            }
        ]
    }

def write_jsonl(items, path):
    with open(path, "w", encoding="utf-8") as f:
        for item in items:
            f.write(json.dumps(item, ensure_ascii=False) + "\n")

def main():
    tables = load_json(RAW_DIR / "tables.json")
    train = load_json(RAW_DIR / "train_spider.json")
    dev = load_json(RAW_DIR / "dev.json")

    schema_map = build_schema_map(tables)

    train_out = [convert_example(item, schema_map) for item in train]
    valid_out = [convert_example(item, schema_map) for item in dev]

    write_jsonl(train_out, OUT_DIR / "train.jsonl")
    write_jsonl(valid_out, OUT_DIR / "valid.jsonl")

    print(f"Saved {len(train_out)} training examples.")
    print(f"Saved {len(valid_out)} validation examples.")

if __name__ == "__main__":
    main()