"""Store snapshots and append newly discovered posts to a local JSONL journal."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
import fcntl
import json
import os
from pathlib import Path
import subprocess
from xml.etree.ElementTree import ParseError
from zoneinfo import ZoneInfo

from readers import SOURCES, dart

ROOT = Path(__file__).resolve().parent
KST = ZoneInfo("Asia/Seoul")


def now():
    return datetime.now(KST)


def next_check(current):
    candidate = current.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
    if candidate.hour > 21:
        candidate += timedelta(days=1)
        candidate = candidate.replace(hour=9)
    return candidate.replace(hour=max(9, candidate.hour))


def collect(source):
    group, name, url, reader = source
    try:
        rows = reader()
        if any(not row["title"] or not row["published"] or
               not row["url"].startswith("https://") for row in rows):
            raise ValueError("게시물 필드가 비어 있거나 형식이 올바르지 않습니다")
        unique = {row["url"]: row for row in rows}
        if not unique and reader is not dart:
            raise ValueError("응답에서 게시물 목록을 확인하지 못했습니다")
        return group, name, url, list(unique.values()), None
    except (OSError, ValueError, KeyError, TypeError, AttributeError, IndexError,
            ParseError, subprocess.SubprocessError) as error:
        return group, name, url, None, str(error)


def sources():
    return [(group, name, url, reader)
            for group, entries in SOURCES.items()
            for name, (url, reader) in entries.items()]


def load_json(path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


def read_journal(path):
    if not path.exists():
        return []
    raw = path.read_bytes()
    # An interrupted append can leave the final line incomplete.
    complete = raw[:raw.rfind(b"\n") + 1]
    return [json.loads(line) for line in complete.splitlines() if line.strip()]


def append_journal(path, rows):
    with path.open("a+b") as journal:
        journal.seek(0)
        raw = journal.read()
        complete_length = raw.rfind(b"\n") + 1
        if complete_length != len(raw):
            journal.truncate(complete_length)
        for row in rows:
            journal.write((json.dumps(row, ensure_ascii=False) + "\n").encode("utf-8"))
        journal.flush()
        os.fsync(journal.fileno())


def save_json(path, value):
    temporary = path.with_suffix(".tmp")
    with temporary.open("w", encoding="utf-8") as handle:
        json.dump(value, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())
    temporary.replace(path)


def save_results(folder, results, checked):
    snapshot = folder / "state.json"
    journal = folder / "new-items.jsonl"
    state = load_json(snapshot, {"sources": {}})
    recorded = {row["url"] for row in read_journal(journal)}
    new = []

    for group, name, url, rows, error in results:
        entry = state["sources"].setdefault(name, {"items": [], "seen": [], "last_success": None})
        entry.update(group=group, url=url, checked_at=checked, error=error)
        if error is not None:
            continue
        seen = set(entry["seen"])
        for row in rows:
            link = row["url"]
            if entry["last_success"] and link not in seen and link not in recorded:
                new.append({**row, "source": name, "group": group, "found_at": checked})
                recorded.add(link)
            seen.add(link)
        entry.update(items=rows, seen=sorted(seen), last_success=checked)

    append_journal(journal, new)
    state.update(checked_at=checked, new_count=len(new))
    save_json(snapshot, state)
    return state


def run():
    with (ROOT / ".watch.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        with ThreadPoolExecutor(max_workers=10) as pool:
            results = list(pool.map(collect, sources()))
        return save_results(ROOT, results, now().isoformat(timespec="seconds"))


if __name__ == "__main__":
    result = run()
    for name, entry in result["sources"].items():
        status = "확인 실패: " + entry["error"] if entry["error"] else f'{len(entry["items"])}건 확인'
        print(f"{name} | {status}")
    print(f'새 글 {result["new_count"]}건')
