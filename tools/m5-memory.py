#!/usr/bin/env python3
"""50 标签内存基线（仅 macOS app）。

复用 SelfTest 的 AURORA_MEMORY_STRESS 路径，解析 MEMORY 行，输出峰值与各阶段数值。
用法：python3 tools/m5-memory.py --app dist/Aurora.app --tabs 50 --out test-results/memory
"""
from __future__ import annotations

import argparse
import json
import os
import re
import signal
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LINE_RE = re.compile(
    r"MEMORY stage=(\S+) appFootprintMB=([\d.]+) webKitRSSMB=([\d.]+) observedTotalMB=([\d.]+)"
    r"(?: helperCount=(\d+))?"
)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--app", default=str(ROOT / "dist" / "Aurora.app"))
    ap.add_argument("--tabs", type=int, default=50)
    ap.add_argument("--url", default="aurora://kernel?page=lab")
    ap.add_argument("--timeout", type=float, default=300)
    ap.add_argument("--out", default=str(ROOT / "test-results" / "memory"))
    ap.add_argument("--isolation", default="shared")
    args = ap.parse_args()

    app = Path(args.app)
    if app.is_dir():
        app = app / "Contents" / "MacOS" / "Aurora"
    if not app.exists():
        print(f"app not found: {app}", file=sys.stderr)
        return 2

    env = os.environ.copy()
    env.update({
        "AURORA_SELFTEST": "1",
        "AURORA_MEMORY_STRESS": str(args.tabs),
        "AURORA_MEMORY_URL": args.url,
        "AURORA_SELFTEST_WAIT": "8",
        "AURORA_PROCESS_ISOLATION": args.isolation,
        "AURORA_DEBUG": "1",
    })
    started = time.time()
    proc = subprocess.Popen([str(app)], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True, cwd=str(ROOT), start_new_session=True)
    timed_out = False
    try:
        stdout, stderr = proc.communicate(timeout=args.timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            proc.kill()
        stdout, stderr = proc.communicate()

    stages = []
    for match in LINE_RE.finditer(stdout):
        helper_count = int(match.group(5)) if match.group(5) is not None else None
        stages.append({
            "stage": match.group(1),
            "appFootprintMB": float(match.group(2)),
            "webKitRSSMB": float(match.group(3)),
            "observedTotalMB": float(match.group(4)),
            "helperCount": helper_count,
        })
    peak = max(stages, key=lambda s: s["observedTotalMB"]) if stages else None
    measurement_valid = bool(peak and peak.get("helperCount", 0) and peak.get("webKitRSSMB", 0) > 0)

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "raw.log").write_text(stdout + "\n" + stderr, encoding="utf-8")
    report = {
        "schema": "aurora.m5.memory.v1",
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "tabs": args.tabs,
        "isolation": args.isolation,
        "url": args.url,
        "timedOut": timed_out,
        "elapsedSeconds": round(time.time() - started, 1),
        "stages": stages,
        "peak": peak,
        "measurementValid": measurement_valid,
        "rssSource": "libproc",
        "baseline": {"referenceMB": 594, "limitMB": 653, "source": "CHANGELOG 1.3.0 50 标签稳定值 +10%"},
    }
    (out / "report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    if peak:
        print(f"peak {peak['observedTotalMB']:.1f} MB at stage={peak['stage']} "
              f"(helpers={peak.get('helperCount')}, valid={measurement_valid}, "
              f"limit {report['baseline']['limitMB']} MB) -> {out/'report.json'}")
    else:
        print(f"no MEMORY lines (timedOut={timed_out}); see {out/'raw.log'}")
        return 1
    return 0 if measurement_valid else 1


if __name__ == "__main__":
    raise SystemExit(main())
