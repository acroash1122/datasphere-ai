from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent

TRAIN_SRC = BASE_DIR / "data" / "processed" / "train.jsonl"
VALID_SRC = BASE_DIR / "data" / "processed" / "valid.jsonl"

DEBUG_TRAIN = BASE_DIR / "data" / "processed" / "debug_train.jsonl"
DEBUG_VALID = BASE_DIR / "data" / "processed" / "debug_valid.jsonl"

def make_debug_file(src, dst, limit):
    with open(src, "r", encoding="utf-8") as f_in, open(dst, "w", encoding="utf-8") as f_out:
        for i, line in enumerate(f_in):
            if i >= limit:
                break
            f_out.write(line)

    print(f"Created {dst} with {limit} examples")

def main():
    make_debug_file(TRAIN_SRC, DEBUG_TRAIN, 100)
    make_debug_file(VALID_SRC, DEBUG_VALID, 50)

if __name__ == "__main__":
    main()