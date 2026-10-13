import json
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
TRAIN_PATH = BASE_DIR / "data" / "processed" / "train.jsonl"
VALID_PATH = BASE_DIR / "data" / "processed" / "valid.jsonl"

def check_file(path):
    print(f"\nChecking: {path}")

    if not path.exists():
        raise FileNotFoundError(f"File not found: {path}")

    count = 0

    with open(path, "r", encoding="utf-8") as f:
        for line_no, line in enumerate(f, start=1):
            obj = json.loads(line)

            assert "messages" in obj, f"Missing messages at line {line_no}"
            assert len(obj["messages"]) == 3, f"Invalid messages length at line {line_no}"

            roles = [m["role"] for m in obj["messages"]]
            assert roles == ["system", "user", "assistant"], f"Invalid roles at line {line_no}: {roles}"

            user_content = obj["messages"][1]["content"]
            assistant_content = obj["messages"][2]["content"]

            assert "Question:" in user_content, f"Missing Question at line {line_no}"
            assert "Schema:" in user_content, f"Missing Schema at line {line_no}"
            assert len(assistant_content.strip()) > 0, f"Empty SQL output at line {line_no}"

            count += 1

    print(f"Valid file. Total examples: {count}")

def main():
    check_file(TRAIN_PATH)
    check_file(VALID_PATH)

if __name__ == "__main__":
    main()
    