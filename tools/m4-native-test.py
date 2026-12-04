#!/usr/bin/env python3
"""M4 macOS 原生绘制验收：单元测试 + 本地素材 + 应用内场景 + 资源泄漏检查。
用法：python3 tools/m4-native-test.py [--build] [--case NAME]
"""
import argparse
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from functools import partial

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / 'tests/engine/m4'
FRAMEWORKS = ['Cocoa', 'WebKit', 'Metal', 'QuartzCore', 'CoreText', 'ImageIO', 'AVFoundation', 'AVKit',
              'UniformTypeIdentifiers']


class Quiet(SimpleHTTPRequestHandler):
    """静态文件服务 + 单段 Range（AVFoundation 渐进播放 MP4 需要字节范围请求）"""

    def log_message(self, *_args):
        pass

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Accept-Ranges', 'bytes')
        super().end_headers()

    def do_GET(self):
        header = self.headers.get('Range', '')
        path = Path(self.translate_path(self.path))
        if not header.startswith('bytes=') or not path.is_file():
            return super().do_GET()
        size = path.stat().st_size
        first, _, last = header[6:].split(',')[0].strip().partition('-')
        try:
            if first == '':
                start, end = max(0, size - int(last)), size - 1
            else:
                start, end = int(first), (int(last) if last else size - 1)
        except ValueError:
            return super().do_GET()
        end = min(end, size - 1)
        if start > end or start >= size:
            self.send_response(416)
            self.send_header('Content-Range', 'bytes */%d' % size)
            self.end_headers()
            return
        self.send_response(206)
        self.send_header('Content-Type', self.guess_type(str(path)))
        self.send_header('Content-Range', 'bytes %d-%d/%d' % (start, end, size))
        self.send_header('Content-Length', str(end - start + 1))
        self.end_headers()
        with path.open('rb') as f:
            f.seek(start)
            try:
                self.wfile.write(f.read(end - start + 1))
            except (BrokenPipeError, ConnectionResetError):
                pass


def swift(sources, output, with_quickjs=False):
    cmd = ['xcrun', 'swiftc', '-O']
    for name in FRAMEWORKS:
        cmd += ['-framework', name]
    links = []
    if with_quickjs:
        # M3 起 macapp 源码依赖 QuickJS 桥接（PageScriptRuntime/QuickJSHost），
        # 编译测试时可执行文件需导入桥接头并链接 QuickJS 静态库。
        cmd += ['-import-objc-header', str(ROOT / 'macapp' / 'AuroraQuickJS.h')]
        qjs = ROOT / '.build' / 'quickjs' / 'libquickjs.a'
        if not qjs.exists():
            raise SystemExit('缺少 %s，请先运行 macapp/build.sh 构建 QuickJS' % qjs)
        links.append(str(qjs))
    subprocess.run(cmd + [str(s) for s in sources] + ['-o', str(output)] + links, check=True, cwd=ROOT)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--build', action='store_true')
    parser.add_argument('--case', default='')
    parser.add_argument('--out', type=Path, default=ROOT / 'test-results/m4')
    args = parser.parse_args()
    out = args.out
    (out / 'snapshots').mkdir(parents=True, exist_ok=True)
    results = []

    if args.build:
        subprocess.run(['bash', str(ROOT / 'macapp/build.sh')], cwd=ROOT, check=True)

    # 1. 原生单元测试（与应用同一份 macapp 源码）
    tests = out / 'native-tests'
    app_sources = [p for p in sorted((ROOT / 'macapp').glob('*.swift')) if p.name != 'main.swift']
    swift(app_sources + [ROOT / 'tests/native/NativePaintTests.swift'], tests, with_quickjs=True)
    run = subprocess.run([str(tests)], cwd=ROOT, text=True, capture_output=True)
    (out / 'native-tests.log').write_text(run.stdout + run.stderr)
    results.append({'case': 'native-unit', 'passed': run.returncode == 0, 'exitCode': run.returncode,
                    'summary': run.stdout.strip().splitlines()[-1] if run.stdout.strip() else ''})
    print('native-unit', 'PASS' if run.returncode == 0 else 'FAIL', flush=True)

    # 2. 本地素材：放在 fixtures/assets 下（被 .gitignore 忽略，每次重新生成）
    assets_tool = out / 'make-m4-assets'
    swift([ROOT / 'tests/native/MakeM4Assets.swift'], assets_tool)
    subprocess.run([str(assets_tool), str(FIXTURES / 'assets')], check=True, cwd=ROOT)

    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(FIXTURES)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = 'http://127.0.0.1:%d' % server.server_port
    app = ROOT / 'dist/Aurora.app/Contents/MacOS/Aurora'
    common = (FIXTURES / 'common.js').read_text()

    def scenario(name, page, wait=90, env_extra=None, expect=None):
        if args.case and args.case not in name:
            return
        probe = out / (name + '-probe.js')
        body = (FIXTURES / (name.split('@')[0] + '-probe.js')).read_text()
        probe.write_text('(async function () {\n' + common + '\ntry {\n' + body +
                         '\n} catch (error) { check("scenario exception", false, String(error && error.message || error) + " | " + String(error && error.stack || ""));'
                         ' return { passed: false, checks: checks, evidence: evidence }; }\n})()\n')
        report = out / (name + '.json')
        if report.exists():
            report.unlink()
        env = dict(os.environ, AURORA_SELFTEST='1', AURORA_M2_TEST='1', AURORA_NATIVE_RENDER='1',
                   AURORA_SELFTEST_SELF_ENGINE='1', AURORA_SELFTEST_URL=base + '/' + page,
                   AURORA_SELFTEST_WAIT=str(wait), AURORA_PROBE=str(probe), AURORA_M2_REPORT=str(report),
                   AURORA_SNAPSHOT=str(out / (name + '-webview.png')),
                   AURORA_NATIVE_SNAPSHOT_DIR=str(out / 'snapshots'))
        env.update(env_extra or {})
        started = time.monotonic()
        try:
            with (out / (name + '.log')).open('w') as stream:
                proc = subprocess.run([str(app)], env=env, cwd=ROOT, stdout=stream, stderr=subprocess.STDOUT,
                                      timeout=wait + 20)
            details = json.loads(report.read_text()) if report.exists() else {}
            passed = proc.returncode == 0 and details.get('passed') is True
            result = {'case': name, 'passed': passed, 'exitCode': proc.returncode, 'report': str(report),
                      'seconds': round(time.monotonic() - started, 1)}
            failed = [c for c in details.get('checks', []) if not c.get('passed')]
            if failed:
                result['failedChecks'] = [{'name': c.get('name'), 'details': c.get('details')} for c in failed][:12]
            if details.get('errors'):
                result['errors'] = details['errors']
        except (OSError, ValueError, subprocess.TimeoutExpired) as error:
            result = {'case': name, 'passed': False, 'error': str(error)}
        results.append(result)
        print(name, 'PASS' if result['passed'] else 'FAIL', flush=True)
        if not result['passed']:
            for c in result.get('failedChecks', []) + [{'name': e} for e in result.get('errors', [])]:
                print('   ', c.get('name'), json.dumps(c.get('details'), ensure_ascii=False)[:300], flush=True)

    try:
        scenario('primitives', 'primitives.html')
        scenario('text', 'text.html')
        scenario('images', 'images.html')
        scenario('media', 'media.html', wait=120)
        scenario('scroll', 'scroll.html', wait=120)
    finally:
        server.shutdown()

    summary = {'schema': 'aurora.m4.batch.v1', 'passed': bool(results) and all(r['passed'] for r in results),
               'results': results, 'host': platform.platform(), 'machine': platform.machine(),
               'timestamp': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
               'limitations': ['Visual comparisons use WebKit Canvas2D as the reference, not Safari page rendering.',
                               'Synthetic wheel events drive scrolling; presentation timing comes from CAMetalDrawable presentedTime.']}
    (out / 'report.json').write_text(json.dumps(summary, indent=2, ensure_ascii=False))
    print('Report:', out / 'report.json')
    return 0 if summary['passed'] else 1


if __name__ == '__main__':
    sys.exit(main())
