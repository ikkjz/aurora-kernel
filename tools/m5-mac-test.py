#!/usr/bin/env python3
"""M5 自检驱动：崩溃恢复、隔离、熔断。

对每种进程隔离模式启动一次 Aurora，读取 aurora.m5.v1 报告并汇总。
用法：
  python3 tools/m5-mac-test.py --app dist/Aurora.app --isolation shared,per-tab --out test-results/m5
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def run_once(app: Path, isolation: str, scenario: str, out: Path, timeout: float) -> dict:
    tag = f"{isolation}-{scenario}"
    report_path = out / f"{tag}.json"
    env = os.environ.copy()
    env.update({
        "AURORA_M5_TEST": "1",
        "AURORA_M5_SCENARIO": scenario,
        "AURORA_M5_REPORT": str(report_path),
        "AURORA_PROCESS_ISOLATION": isolation,
        "AURORA_DEBUG": "1",
    })
    started = time.time()
    timed_out = False
    try:
        proc = subprocess.run([str(app)], env=env, capture_output=True, text=True,
                              timeout=timeout, cwd=str(ROOT))
        stdout, stderr, code = proc.stdout, proc.stderr, proc.returncode
    except subprocess.TimeoutExpired as exc:
        timed_out = True
        stdout = (exc.stdout or b"").decode("utf-8", "replace") if isinstance(exc.stdout, bytes) else (exc.stdout or "")
        stderr = (exc.stderr or b"").decode("utf-8", "replace") if isinstance(exc.stderr, bytes) else (exc.stderr or "")
        code = None
    elapsed = round(time.time() - started, 1)
    report = None
    if report_path.exists():
        try:
            report = json.loads(report_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            report = None
    return {
        "tag": tag,
        "isolation": isolation,
        "scenario": scenario,
        "exit": code,
        "timedOut": timed_out,
        "elapsedSeconds": elapsed,
        "report": report,
        "stdoutTail": stdout[-1500:] if report is None else "",
        "stderrTail": stderr[-800:] if report is None else "",
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--app", default=str(ROOT / "dist" / "Aurora.app"))
    ap.add_argument("--isolation", default="shared")
    ap.add_argument("--scenario", default="all")
    ap.add_argument("--out", default=str(ROOT / "test-results" / "m5"))
    ap.add_argument("--timeout", type=float, default=420)
    args = ap.parse_args()

    app = Path(args.app)
    if app.is_dir():
        app = app / "Contents" / "MacOS" / "Aurora"
    if not app.exists():
        print(f"app not found: {app}", file=sys.stderr)
        return 2

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    modes = [m.strip() for m in args.isolation.split(",") if m.strip()]
    runs = []
    for mode in modes:
        print(f"== isolation={mode} scenario={args.scenario} ==")
        result = run_once(app, mode, args.scenario, out, args.timeout)
        runs.append(result)
        report = result["report"]
        if report:
            checks = report.get("checks", [])
            failed = [c["name"] for c in checks if not c.get("passed")]
            metrics = report.get("metrics", {})
            recovery = metrics.get("recovery", {})
            print(f"   passed={report.get('passed')} checks={len(checks)} failed={failed}")
            print(f"   recovery={recovery.get('succeeded')}/{recovery.get('attempts')} "
                  f"median={recovery.get('medianMs')}ms affected={metrics.get('isolation', {}).get('affectedTabs')} "
                  f"giveUps={metrics.get('circuit', {}).get('giveUps')}")
        else:
            print(f"   no report; exit={result['exit']} timedOut={result['timedOut']}")

    summary = {
        "schema": "aurora.m5.batch.v1",
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "runs": runs,
    }
    (out / "batch.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    ok = all(r["report"] and r["report"].get("passed") for r in runs)
    print(f"M5 batch {'PASS' if ok else 'FAIL'} -> {out/'batch.json'}")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
