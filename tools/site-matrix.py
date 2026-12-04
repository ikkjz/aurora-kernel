#!/usr/bin/env python3
"""站点矩阵（仅 macOS app）。

逐站点独立进程启动 Aurora，用自研内核渲染并采集盒数/节点数/耗时，
按错误码归类失败原因。不可达站点（DNS/TLS）单独统计，不与内核失败混算。

用法：
  python3 tools/site-matrix.py --app dist/Aurora.app --tier both --out test-results/sites
"""
from __future__ import annotations

import argparse
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITES = ROOT / "tests" / "sites"

OK_RE = re.compile(r"SELFTEST OK (\d+) boxes \| (\d+) nodes \| (.*?) \| (.*?) \| (\d+) sheets")

DNS_MARKERS = ("-1003", "Could not find the server", "A server with the specified hostname")
TLS_MARKERS = ("-1200", "-1201", "-1202", "SSL", "certificate")
OFFLINE_MARKERS = ("-1009", "The Internet connection appears to be offline")


def classify(stdout: str, stderr: str, exit_code, timed_out: bool) -> tuple[str, str]:
    if timed_out:
        return "timeout", "app did not finish within budget"
    if OK_RE.search(stdout):
        return "rendered", ""
    blob = stdout + "\n" + stderr
    for marker in OFFLINE_MARKERS:
        if marker in blob:
            return "unreachable", "offline"
    for marker in DNS_MARKERS:
        if marker in blob:
            return "unreachable", "dns"
    for marker in TLS_MARKERS:
        if marker in blob:
            return "unreachable", "tls"
    m = re.search(r"FAIL (-?\d+)", stdout)
    if m:
        code = m.group(1)
        if code == "-1001":
            return "unreachable", "request-timeout"
        if code.startswith("-118") or code.startswith("-119"):
            return "failed", "network-policy"
        return "failed", f"native-error {code}"
    if "SNAPSHOT FAILED" in stdout:
        return "failed", "snapshot"
    if exit_code not in (0, None):
        return "failed", f"crash exit={exit_code}"
    return "failed", "no-selftest-output"


def _drain(stream, sink: list) -> None:
    try:
        for line in stream:
            sink.append(line)
    except (ValueError, OSError):
        pass


def run_site(app: Path, url: str, png: Path, timeout: float) -> dict:
    """单站点渲染。与 WPT 运行器一致：看到结果行后主动收尾，避免截图回调卡住进程。"""
    env = os.environ.copy()
    env.update({
        "AURORA_SELFTEST": "1",
        "AURORA_SELFTEST_URL": url,
        "AURORA_SELFTEST_SELF_ENGINE": "1",
        "AURORA_SELFTEST_WAIT": str(max(8, int(timeout) - 12)),
        "AURORA_SNAPSHOT": str(png),
        "AURORA_DEBUG": "1",
    })
    started = time.time()
    lines: list[str] = []
    errs: list[str] = []
    proc = subprocess.Popen([str(app)], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True, bufsize=1, cwd=str(ROOT), start_new_session=True)
    for stream, sink in ((proc.stdout, lines), (proc.stderr, errs)):
        threading.Thread(target=_drain, args=(stream, sink), daemon=True).start()

    deadline = started + timeout
    ok_at = None
    timed_out = False
    while time.time() < deadline:
        if ok_at is None and any(l.startswith("SELFTEST OK") for l in lines):
            ok_at = time.time()
        if ok_at is not None:
            if any(l.startswith("SNAPSHOT") for l in lines) or time.time() - ok_at > 2:
                break
        # 已明确失败（错误页已加载）时不必等到超时
        if any("FAIL " in l for l in lines) and time.time() - started > 8:
            break
        if proc.poll() is not None:
            break
        time.sleep(0.1)
    else:
        timed_out = True

    if proc.poll() is None:
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            proc.kill()
    try:
        code = proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        code = None
    time.sleep(0.2)

    stdout = "".join(lines)
    stderr = "".join(errs)
    elapsed = time.time() - started
    status, reason = classify(stdout, stderr, code, timed_out and ok_at is None)
    boxes = nodes = sheets = 0
    title = page_url = ""
    match = OK_RE.search(stdout)
    if match:
        boxes, nodes = int(match.group(1)), int(match.group(2))
        title, page_url = match.group(3), match.group(4)
        sheets = int(match.group(5))
        if boxes == 0:
            status, reason = "failed", "zero-boxes"
    return {
        "status": status,
        "reason": reason,
        "boxes": boxes,
        "nodes": nodes,
        "sheets": sheets,
        "title": title,
        "finalURL": page_url,
        "seconds": round(elapsed, 2),
        "exit": code,
        "snapshot": str(png) if png.exists() else None,
        "stdout_tail": stdout[-800:] if status != "rendered" else "",
    }


def load_p0() -> list[dict]:
    data = json.loads((SITES / "matrix.json").read_text(encoding="utf-8"))
    return data.get("p0", [])


def load_full() -> list[dict]:
    path = ROOT / "macapp" / "sites.txt"
    entries = []
    for line in path.read_text(encoding="utf-8").splitlines():
        host = line.strip()
        if not host or host.startswith("#"):
            continue
        entries.append({"id": host, "url": f"https://{host}/", "module": "full"})
    return entries


def summarize(entries: list[dict]) -> dict:
    total = len(entries)
    rendered = [e for e in entries if e["status"] == "rendered"]
    unreachable = [e for e in entries if e["status"] == "unreachable"]
    failed = [e for e in entries if e["status"] == "failed"]
    reachable = total - len(unreachable)
    times = sorted(e["seconds"] for e in rendered)
    median = times[len(times) // 2] if times else 0
    return {
        "attempted": total,
        "rendered": len(rendered),
        "unreachable": len(unreachable),
        "failed": len(failed),
        "reachable": reachable,
        "renderRate": round(len(rendered) / reachable, 4) if reachable else 0,
        "coverageRate": round(len(rendered) / total, 4) if total else 0,
        "medianSeconds": median,
        "failures": [{"id": e["id"], "reason": e["reason"], "boxes": e["boxes"]} for e in failed],
        "unreachableList": [{"id": e["id"], "reason": e["reason"]} for e in unreachable],
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--app", default=str(ROOT / "dist" / "Aurora.app"))
    ap.add_argument("--tier", choices=["p0", "full", "both"], default="p0")
    ap.add_argument("--out", default=str(ROOT / "test-results" / "sites"))
    ap.add_argument("--timeout", type=float, default=50)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--start", type=int, default=0, help="从分层清单的第 N 项开始（0-based）")
    ap.add_argument("--resume", action="store_true", help="跳过已有 report.json 中已完成的站点，并合并结果")
    args = ap.parse_args()

    app = Path(args.app)
    if app.is_dir():
        app = app / "Contents" / "MacOS" / "Aurora"
    if not app.exists():
        print(f"app not found: {app}", file=sys.stderr)
        return 2

    out = Path(args.out)
    shots = out / "shots"
    shots.mkdir(parents=True, exist_ok=True)

    groups: dict[str, list[dict]] = {}
    if args.tier in ("p0", "both"):
        groups["p0"] = load_p0()
    if args.tier in ("full", "both"):
        groups["full"] = load_full()
    if args.start:
        for key in groups:
            groups[key] = groups[key][args.start:]
    if args.limit:
        for key in groups:
            groups[key] = groups[key][:args.limit]

    report_file = out / "report.json"
    report: dict = {"schema": "aurora.sites.v1", "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
                    "app": str(app), "tiers": {}}
    if args.resume and report_file.exists():
        try:
            prior = json.loads(report_file.read_text(encoding="utf-8"))
            report["tiers"] = prior.get("tiers", {})
        except (json.JSONDecodeError, OSError):
            pass

    for tier, entries in groups.items():
        prior_sites = report["tiers"].get(tier, {}).get("sites", [])
        existing = {s["id"]: s for s in prior_sites if "id" in s}
        work = [s for s in entries if s["id"] not in existing]
        results = list(existing.values())
        print(f"== {tier}: {len(entries)} selected, {len(existing)} prior, {len(work)} to run ==")
        for index, site in enumerate(work, 1):
            slug = re.sub(r"[^a-z0-9]+", "-", site["id"].lower()).strip("-") or f"site-{index}"
            png = shots / f"{tier}-{slug}.png"
            print(f"[{index}/{len(work)}] {site['id']} ", end="", flush=True)
            started = time.time()
            result = run_site(app, site["url"], png, args.timeout)
            result.update({"id": site["id"], "url": site["url"], "module": site.get("module", "")})
            expected = site.get("expect")
            if expected is not None and result["status"] == "rendered" and result["boxes"] < expected:
                result["status"] = "failed"
                result["reason"] = f"boxes {result['boxes']} < expect {expected}"
            results.append(result)
            print(f"{result['status']} boxes={result['boxes']} {result['seconds']}s")

        summary = summarize(results)
        report["tiers"][tier] = {"summary": summary, "sites": results}
        print(f"== {tier}: {summary['rendered']}/{summary['attempted']} rendered, "
              f"{summary['unreachable']} unreachable, {summary['failed']} failed ==")

    out.mkdir(parents=True, exist_ok=True)
    report["generatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    report["app"] = str(app)
    report_file.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"report -> {report_file}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
