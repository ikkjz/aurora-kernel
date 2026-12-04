#!/usr/bin/env python3
"""WPT 子集运行器（仅 macOS app）。

对清单里的每个 reftest：分别用 Aurora 自研内核渲染 test 与 ref，截图后做像素比对。
测试页与参考页都由同一个内核渲染，因此不需要外部浏览器生成的基线图。

用法：
  python3 tools/wpt-run.py --app dist/Aurora.app \
      --manifest tests/wpt/manifest.json \
      --manifest tests/wpt/manifest.wpt.json \
      --out test-results/wpt
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

from PIL import Image, ImageChops

ROOT = Path(__file__).resolve().parent.parent
WPT_DIR = ROOT / "tests" / "wpt"
FIXTURES = WPT_DIR / "fixtures"
CACHE = WPT_DIR / "cache"

BOX_RE = r"SELFTEST OK (\d+) boxes \| (\d+) nodes \|"


def make_server(port: int):
    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(CACHE), **kwargs)

        def translate_path(self, path):
            clean = urlparse(path).path
            if clean.startswith("/fixtures/"):
                rel = clean[len("/fixtures/"):]
                target = (FIXTURES / rel).resolve()
                if str(target).startswith(str(FIXTURES.resolve())):
                    return str(target)
                return str(FIXTURES / "__blocked__")
            return super().translate_path(path)

        def log_message(self, *args):
            pass

    return ThreadingHTTPServer(("127.0.0.1", port), Handler)


def _drain(stream, sink: list) -> None:
    try:
        for line in stream:
            sink.append(line)
    except (ValueError, OSError):
        pass


def run_page(app: Path, url: str, png: Path, timeout: float) -> dict:
    """启动一次 app 渲染单页。

    app 在输出 SELFTEST OK 后可能因截图回调未返回而不退出，因此这里主动收尾：
    检测到结果行并给截图留出落盘时间后，直接终止整个进程组。
    """
    env = os.environ.copy()
    env.update({
        "AURORA_SELFTEST": "1",
        "AURORA_SELFTEST_URL": url,
        "AURORA_SELFTEST_SELF_ENGINE": "1",
        "AURORA_SELFTEST_WAIT": str(min(30, max(6, int(timeout) - 12))),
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
    ok_at: float | None = None
    timed_out = False
    while time.time() < deadline:
        if ok_at is None and any(l.startswith("SELFTEST OK") for l in lines):
            ok_at = time.time()
        if ok_at is not None:
            got_snapshot = any(l.startswith("SNAPSHOT") for l in lines)
            if got_snapshot or time.time() - ok_at > 3:
                break
        if proc.poll() is not None:
            break
        time.sleep(0.05)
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

    out = "".join(lines)
    err = "".join(errs)
    elapsed = time.time() - started
    boxes = nodes = 0
    ok = ok_at is not None
    for line in lines:
        if line.startswith("SELFTEST OK"):
            parts = line.split("|")
            try:
                boxes = int(parts[0].strip().split()[2])
                nodes = int(parts[1].strip().split()[0])
            except (IndexError, ValueError):
                pass
            break
    return {
        "exit": "timeout" if timed_out and not ok else code,
        "selftest": ok,
        "boxes": boxes,
        "nodes": nodes,
        "seconds": round(elapsed, 2),
        "stdout_tail": out[-2000:],
        "stderr_tail": err[-1000:],
        "png": png if png.exists() else None,
    }


def diff_ratio(a: Path, b: Path, tolerance: int = 8) -> tuple[float, tuple[int, int], tuple[int, int]]:
    with Image.open(a) as ia, Image.open(b) as ib:
        ia = ia.convert("RGB")
        ib = ib.convert("RGB")
        size_a, size_b = ia.size, ib.size
        w, h = min(ia.width, ib.width), min(ia.height, ib.height)
        if w <= 0 or h <= 0:
            return 1.0, size_a, size_b
        if ia.size != (w, h):
            ia = ia.crop((0, 0, w, h))
        if ib.size != (w, h):
            ib = ib.crop((0, 0, w, h))
        delta = ImageChops.difference(ia, ib).convert("L")
        hist = delta.histogram()
        different = sum(hist[tolerance + 1:])
        return different / float(w * h), size_a, size_b


def load_manifest(path: Path) -> list[dict]:
    data = json.loads(path.read_text(encoding="utf-8"))
    return data.get("cases", [])


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--app", default=str(ROOT / "dist" / "Aurora.app"))
    ap.add_argument("--manifest", action="append", default=[])
    ap.add_argument("--out", default=str(ROOT / "test-results" / "wpt"))
    ap.add_argument("--only", default="", help="逗号分隔的用例 id")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--timeout", type=float, default=35)
    ap.add_argument("--port", type=int, default=0)
    ap.add_argument("--keep", action="store_true")
    ap.add_argument("--resume", action="store_true", help="跳过已有 report.json 中已完成的用例，并合并结果")
    args = ap.parse_args()

    app = Path(args.app)
    if app.is_dir():
        app = app / "Contents" / "MacOS" / "Aurora"
    if not app.exists():
        print(f"app not found: {app}", file=sys.stderr)
        return 2

    manifest_paths = [Path(p) for p in args.manifest] or [WPT_DIR / "manifest.json"]
    cases: list[dict] = []
    for path in manifest_paths:
        if path.exists():
            cases.extend(load_manifest(path))
        else:
            print(f"skip missing manifest: {path}")

    selected = {s.strip() for s in args.only.split(",") if s.strip()}
    if selected:
        cases = [c for c in cases if c["id"] in selected]
    if args.limit:
        cases = cases[:args.limit]
    if not cases:
        print("no cases", file=sys.stderr)
        return 2

    out = Path(args.out)
    shots = out / "shots"
    shots.mkdir(parents=True, exist_ok=True)
    report_file = out / "report.json"
    existing: dict[str, dict] = {}
    if args.resume and report_file.exists():
        try:
            prior = json.loads(report_file.read_text(encoding="utf-8"))
            existing = {c["id"]: c for c in prior.get("cases", []) if "id" in c}
        except (json.JSONDecodeError, OSError):
            existing = {}
    work_cases = [c for c in cases if c["id"] not in existing]
    print(f"selected {len(cases)} cases, {len(existing)} prior results, {len(work_cases)} to run")

    server = make_server(args.port)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{port}"
    print(f"serving {CACHE} + /fixtures/ on {base}")

    results = list(existing.values())
    work = Path(tempfile.mkdtemp(prefix="aurora-wpt-"))
    try:
        for index, case in enumerate(work_cases, 1):
            cid = case["id"]
            threshold = float(case.get("threshold", 0.005))

            def resolve(target: str) -> str:
                return target if target.startswith("http") else f"{base}/{target.lstrip('/')}"

            test_url = resolve(case["test"])
            ref_url = resolve(case["ref"])
            test_png = work / f"{cid}-test.png"
            ref_png = work / f"{cid}-ref.png"
            print(f"[{index}/{len(work_cases)}] {cid} ", end="", flush=True)

            t = run_page(app, test_url, test_png, args.timeout)
            r = run_page(app, ref_url, ref_png, args.timeout)
            entry = {
                "id": cid,
                "module": case.get("module", "unknown"),
                "source": case.get("source", "local"),
                "threshold": threshold,
                "boxes": t["boxes"],
                "nodes": t["nodes"],
                "seconds": round(t["seconds"] + r["seconds"], 2),
            }
            if not t["selftest"] or not r["selftest"]:
                entry.update({"status": "error", "reason": "selftest did not complete",
                             "test_exit": t["exit"], "ref_exit": r["exit"],
                             "test_tail": t["stdout_tail"][-400:], "ref_tail": r["stdout_tail"][-400:]})
            elif not t["png"] or not r["png"]:
                entry.update({"status": "error", "reason": "snapshot missing"})
            elif t["boxes"] == 0:
                entry.update({"status": "error", "reason": "zero boxes"})
            else:
                try:
                    ratio, sa, sb = diff_ratio(t["png"], r["png"])
                    entry["diff"] = round(ratio, 5)
                    entry["test_size"] = list(sa)
                    entry["ref_size"] = list(sb)
                    entry["status"] = "pass" if ratio <= threshold else "fail"
                except Exception as exc:  # noqa: BLE001
                    entry.update({"status": "error", "reason": f"diff failed: {exc}"})

            if args.keep and entry["status"] != "pass":
                for src, tag in ((t["png"], "test"), (r["png"], "ref")):
                    if src and Path(src).exists():
                        shutil.copy(src, shots / f"{cid}-{tag}.png")
                entry["screenshots"] = [f"shots/{cid}-test.png", f"shots/{cid}-ref.png"]
            print(entry["status"], entry.get("diff", ""))
            results.append(entry)
    finally:
        server.shutdown()
        if not args.keep:
            shutil.rmtree(work, ignore_errors=True)

    passed = [r for r in results if r["status"] == "pass"]
    failed = [r for r in results if r["status"] == "fail"]
    errored = [r for r in results if r["status"] == "error"]
    by_module: dict[str, dict] = {}
    for r in results:
        bucket = by_module.setdefault(r["module"], {"total": 0, "passed": 0})
        bucket["total"] += 1
        bucket["passed"] += 1 if r["status"] == "pass" else 0
    for bucket in by_module.values():
        bucket["rate"] = round(bucket["passed"] / bucket["total"], 4) if bucket["total"] else 0

    report = {
        "schema": "aurora.wpt.v1",
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "app": str(app),
        "total": len(results),
        "passed": len(passed),
        "failed": len(failed),
        "errored": len(errored),
        "skipped": 0,
        "rate": round(len(passed) / len(results), 4) if results else 0,
        "byModule": by_module,
        "cases": results,
    }
    out.mkdir(parents=True, exist_ok=True)
    (out / "report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"WPT {len(passed)}/{len(results)} passed (rate {report['rate']:.2%}) -> {out/'report.json'}")
    return 0 if not errored else 1


if __name__ == "__main__":
    raise SystemExit(main())
