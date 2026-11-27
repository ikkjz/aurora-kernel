#!/usr/bin/env python3
"""批量访问主流站点，收集内核自检结果与首屏截图。

用法:
  python3 macapp/batchtest.py [站点列表文件] [并发数]

默认读取 macapp/sites.txt，结果写到 /tmp/aurora100/（results.csv + shots/*.png）。
"""
import csv
import os
import re
import signal
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BIN = os.path.join(ROOT, "dist", "Aurora.app", "Contents", "MacOS", "Aurora")
OUT = "/tmp/aurora100"
SHOTS = os.path.join(OUT, "shots")
WAIT = os.environ.get("AURORA_BATCH_WAIT", "30")
HARD_TIMEOUT = float(os.environ.get("AURORA_BATCH_TIMEOUT", "90"))


def slug(url: str) -> str:
    s = re.sub(r"^https?://", "", url)
    s = re.sub(r"[^a-zA-Z0-9._-]+", "_", s).strip("_")
    return s[:80] or "site"


def run_one(url: str, idx: int):
    name = slug(url)
    shot = os.path.join(SHOTS, "%03d_%s.png" % (idx, name))
    env = dict(os.environ)
    env.update({
        "AURORA_SELFTEST": "1",
        "AURORA_SELFTEST_URL": url,
        "AURORA_SELFTEST_WAIT": WAIT,
        "AURORA_SNAPSHOT": shot,
    })
    started = time.time()
    proc = subprocess.Popen(
        [BIN], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        preexec_fn=os.setsid, text=True, errors="replace",
    )
    note = ""
    out = ""
    try:
        out, _ = proc.communicate(timeout=HARD_TIMEOUT)
    except subprocess.TimeoutExpired:
        note = "硬超时(可能卡死在布局/解析)"
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except Exception:
            pass
        try:
            out, _ = proc.communicate(timeout=5)
        except Exception:
            out = ""
    elapsed = round(time.time() - started, 1)

    row = {
        "idx": idx, "url": url, "ok": 0, "boxes": "", "nodes": "",
        "title": "", "final_url": "", "sheets": "", "secs": elapsed,
        "note": note, "shot": os.path.basename(shot) if os.path.exists(shot) else "",
    }
    line = [l for l in (out or "").splitlines() if l.startswith("SELFTEST")]
    if not line:
        row["note"] = (note + ";未输出结果").strip(";")
        row["raw"] = (out or "").strip().replace("\n", " ")[-200:]
        return row
    text = line[0]
    m = re.match(r"SELFTEST OK (\d+) boxes \| (\d+) nodes \| (.*) \| (\S*) \| (\d+) sheets", text)
    if not m:
        row["note"] = (note + ";SELFTEST FAIL").strip(";")
        row["raw"] = text[-200:]
        return row
    row.update({
        "ok": 1, "boxes": int(m.group(1)), "nodes": int(m.group(2)),
        "title": m.group(3), "final_url": m.group(4), "sheets": int(m.group(5)),
    })
    if "无法访问此页面" in row["title"]:
        row["note"] = "加载失败页面"
    if row["boxes"] and row["boxes"] < 20:
        row["note"] = (row["note"] + ";内容极少").strip(";")
    return row


def main():
    sites_file = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "macapp", "sites.txt")
    workers = int(sys.argv[2]) if len(sys.argv) > 2 else 3
    os.makedirs(SHOTS, exist_ok=True)
    urls = []
    with open(sites_file) as f:
        for raw in f:
            u = raw.strip()
            if u and not u.startswith("#"):
                urls.append(u if "://" in u else "https://" + u)

    rows = []
    t0 = time.time()
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = {pool.submit(run_one, u, i + 1): u for i, u in enumerate(urls)}
        for fut in as_completed(futs):
            row = fut.result()
            rows.append(row)
            flag = "OK " if row["ok"] else "ERR"
            print("[%s] %3d %-28s %5s boxes %5s nodes %-40s %ss %s" % (
                flag, row["idx"], row["url"][:28], row["boxes"], row["nodes"],
                (row["title"] or row["note"])[:40], row["secs"], row["note"]), flush=True)

    rows.sort(key=lambda r: r["idx"])
    fields = ["idx", "url", "ok", "boxes", "nodes", "title", "final_url", "sheets", "secs", "note", "shot", "raw"]
    with open(os.path.join(OUT, "results.csv"), "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow(r)

    ok = [r for r in rows if r["ok"] and "无法访问此页面" not in r["title"]]
    print("\n==== 汇总 ====")
    print("总数 %d | 成功 %d | 失败 %d | 用时 %.1f 分钟" % (
        len(rows), len(ok), len(rows) - len(ok), (time.time() - t0) / 60))
    fails = [r for r in rows if r not in ok]
    if fails:
        print("失败站点:")
        for r in fails:
            print("  %s  %s  %s" % (r["url"], r["note"], r["title"][:40]))
    print("CSV: %s" % os.path.join(OUT, "results.csv"))


if __name__ == "__main__":
    main()
