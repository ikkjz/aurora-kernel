#!/usr/bin/env python3
"""M2 macOS batch runner: fixtures, native app probes, negative controls and evidence.
Run: python3 tools/macos-engine-test.py --build --suite app
"""
import argparse
import html
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, parse_qs

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / 'tests/engine/m2'


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def reply(self, body, status=200, headers=None):
        data = body.encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self):
        parts = urlsplit(self.path)
        if parts.path == '/interaction':
            return self.reply((FIXTURES / 'interaction.html').read_text())
        if parts.path == '/slow':
            time.sleep(0.7)
        if parts.path == '/delayed.css':
            time.sleep(0.5)
            return self.reply('body{color:rgb(1,2,3)}')
        if parts.path == '/redirect':
            return self.reply('', 302, {'Location': '/destination'})
        if parts.path == '/failure':
            return self.reply('failure fixture', 503)
        if parts.path == '/echo':
            return self.echo('GET', parse_qs(parts.query, keep_blank_values=True))
        return self.reply('<!doctype html><html><head><title>Destination</title></head>'
                          '<body><h1 id="destination">Destination</h1><div id="section">section</div></body></html>')

    def do_POST(self):
        length = int(self.headers.get('Content-Length', 0))
        if length > 1024 * 1024:
            return self.reply('too large', 413)
        data = self.rfile.read(length).decode('utf-8')
        self.echo('POST', parse_qs(data, keep_blank_values=True))

    def echo(self, method, fields):
        payload = json.dumps({'method': method, 'fields': fields}, ensure_ascii=False)
        self.reply('<!doctype html><html><head><title>Echo response</title></head><body>'
                   '<h1>Echo response</h1><pre id="payload">' + html.escape(payload) + '</pre></body></html>')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--build', action='store_true')
    parser.add_argument('--suite', choices=['units', 'app', 'sites', 'all'], default='all')
    parser.add_argument('--out', type=Path, default=ROOT / 'test-results/m2')
    parser.add_argument('--case', default='')
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    results = []
    if args.build:
        subprocess.run(['bash', str(ROOT / 'macapp/build.sh')], cwd=ROOT, check=True)
    if args.suite in ('units', 'all'):
        for source in sorted(FIXTURES.glob('*-unit.mjs')):
            run = subprocess.run(['node', str(source)], cwd=ROOT, text=True, capture_output=True)
            log = args.out / (source.stem + '.log')
            log.write_text(run.stdout + run.stderr)
            results.append({'case': source.stem, 'passed': run.returncode == 0, 'exitCode': run.returncode, 'log': str(log)})
            print(source.stem, 'PASS' if run.returncode == 0 else 'FAIL', flush=True)
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = 'http://127.0.0.1:' + str(server.server_port)
    app = ROOT / 'dist/Aurora.app/Contents/MacOS/Aurora'

    def scenario(name, url, probe=None, source=None, expected_failure=False, wait=120, extra_env=None):
        if args.case and args.case not in name:
            return
        if source is not None:
            probe = args.out / (name + '-probe.js')
            probe.write_text(source)
        report = args.out / (name + '.json')
        shot = args.out / (name + '.png')
        log = args.out / (name + '.log')
        # Never accept a report left by a prior run if this app fails before writing.
        if report.exists():
            report.unlink()
        env = dict(os.environ, AURORA_SELFTEST='1', AURORA_M2_TEST='1',
                   AURORA_SELFTEST_SELF_ENGINE='1', AURORA_SELFTEST_URL=url,
                   AURORA_SELFTEST_WAIT=str(wait), AURORA_PROBE=str(probe),
                   AURORA_M2_REPORT=str(report), AURORA_SNAPSHOT=str(shot))
        env.update(extra_env or {})
        started = time.monotonic()
        try:
            with log.open('w') as stream:
                run = subprocess.run([str(app)], env=env, cwd=ROOT, stdout=stream,
                                     stderr=subprocess.STDOUT, timeout=wait + 15)
            details = json.loads(report.read_text()) if report.exists() else {}
            passed = (run.returncode != 0 and details.get('passed') is False) if expected_failure else (
                run.returncode == 0 and details.get('passed') is True)
            result = {'case': name, 'passed': passed, 'expectedFailure': expected_failure,
                      'exitCode': run.returncode, 'report': str(report), 'log': str(log),
                      'seconds': round(time.monotonic() - started, 2)}
        except (OSError, ValueError, subprocess.TimeoutExpired) as error:
            result = {'case': name, 'passed': False, 'error': str(error), 'log': str(log)}
        results.append(result)
        print(name, 'PASS' if result['passed'] else 'FAIL', flush=True)

    try:
        if args.suite in ('app', 'all'):
            # 盒数基线：js-2.0.1 布局修正后的实测值（已用纯净上游内核复核，非回归）
            for page, count in [('typeset', 123), ('flex', 140), ('table', 196), ('forms', 110), ('lab', 151)]:
                scenario('baseline-' + page, 'aurora://kernel?page=' + page,
                         source='({passed:AuroraApp.engine.stats.boxes===' + str(count) + ',checks:[{name:"M1 boxes",passed:AuroraApp.engine.stats.boxes===' + str(count) + '}]})')
            scenario('interaction', base + '/interaction', probe=FIXTURES / 'interaction-probe.js', wait=240)
            scenario('rendering', base + '/interaction', probe=FIXTURES / 'rendering-probe.js', wait=120)
            scenario('fallback-performance', base + '/interaction', probe=FIXTURES / 'fallback-performance-probe.js',
                     extra_env={'AURORA_DISABLE_WASM': '1', 'AURORA_NATIVE_RENDER': '0'})
            scenario('negative-assertion', base + '/interaction', source='({passed:false,checks:[{name:"deliberate",passed:false}]})', expected_failure=True)
            scenario('negative-exception', base + '/interaction', source='(()=>{throw new Error("deliberate")})()', expected_failure=True)
            scenario('negative-timeout', base + '/interaction', source='new Promise(()=>{})', expected_failure=True, wait=15)
        if args.suite in ('sites', 'all'):
            manifest = json.loads((ROOT / 'tests/sites/m2.json').read_text())
            for site in manifest['sites']:
                scenario('site-' + site['id'], site['url'], source=(FIXTURES / 'site-probe.js').read_text().replace('__SITE_CONFIG__', json.dumps(site)), wait=180)
    finally:
        server.shutdown()
    report = {'schema': 'aurora.m2.batch.v1', 'passed': bool(results) and all(x['passed'] for x in results),
              'results': results, 'host': platform.platform(), 'timestamp': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
              'manualIME': 'not-tested', 'memoryComparison': 'not-tested',
              'limitations': ['AppKit events are synthetic; real system IME/clipboard requires a manual acceptance record.',
                              'This runner does not claim an M1-versus-M2 memory comparison unless separately recorded.']}
    destination = args.out / 'report.json'
    destination.write_text(json.dumps(report, indent=2, ensure_ascii=False))
    print('Report:', destination, flush=True)
    return 0 if report['passed'] else 1


if __name__ == '__main__':
    sys.exit(main())
