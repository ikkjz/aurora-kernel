#!/usr/bin/env python3
"""Build and drive the real macOS chrome, with light/dark screenshots.

Default: test the working tree. To avoid in-progress kernel/M5 edits, use
  python3 tools/ui-smoke.py --isolated-base <committed-revision>
This copies the committed tree to a temporary directory, overlays only the
macOS UI files, and adds the start-page style hook. It never stashes, resets,
or commits the user's working tree.
"""
import argparse
import io
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
UI_FILES = ['BrowserChrome.swift', 'ChromeStartPage.swift', 'TabStripView.swift',
            'OmniboxField.swift', 'BrowserWindowController.swift']
FRAMEWORKS = ['Cocoa', 'WebKit', 'Metal', 'QuartzCore', 'CoreText', 'ImageIO',
              'AVFoundation', 'AVKit', 'UniformTypeIdentifiers']


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--isolated-base')
    parser.add_argument('--out', type=Path, default=ROOT / 'test-results/ui')
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    build = Path(tempfile.mkdtemp(prefix='aurora-ui-smoke-'))
    source = ROOT
    if args.isolated_base:
        revision = subprocess.check_output(['git', 'rev-parse', '--verify', args.isolated_base + '^{commit}'], cwd=ROOT, text=True).strip()
        source = build / 'source'
        source.mkdir()
        archive = subprocess.check_output(['git', 'archive', revision], cwd=ROOT)
        with tarfile.open(fileobj=io.BytesIO(archive)) as stream:
            stream.extractall(source, filter='data')
        for name in UI_FILES:
            shutil.copy2(ROOT / 'macapp' / name, source / 'macapp' / name)
        factory = source / 'macapp/WebViewFactory.swift'
        text = factory.read_text()
        if 'ChromeStartPage.script' not in text:
            anchor = '            // 起始页与自研内核页都注入 auroraShell 桥：'
            if text.count(anchor) != 1:
                raise RuntimeError('Start-page hook location changed; adapt the isolated UI test explicitly')
            text = text.replace(anchor, '            if kind == .start {\n'
                                '                config.userContentController.addUserScript(WKUserScript(source: ChromeStartPage.script, injectionTime: .atDocumentEnd, forMainFrameOnly: true))\n'
                                '            }\n' + anchor)
            factory.write_text(text)
    app = build / 'AuroraUIPreview.app'
    contents = app / 'Contents'
    resources = contents / 'Resources'
    web = resources / 'web'
    web.mkdir(parents=True)
    (contents / 'MacOS').mkdir()
    metadata = plistlib.loads((source / 'macapp/Info.plist').read_bytes())
    metadata.update(CFBundleIdentifier='com.aurora.chrome-preview', CFBundleExecutable='Aurora', CFBundleName='Aurora UI Preview')
    (contents / 'Info.plist').write_bytes(plistlib.dumps(metadata))
    shutil.copy2(source / 'index.html', web / 'index.html')
    for name in ['css', 'js', 'assets']:
        shutil.copytree(source / name, web / name)
    if (source / 'macapp/Aurora.icns').exists():
        shutil.copy2(source / 'macapp/Aurora.icns', resources / 'Aurora.icns')
    command = ['xcrun', 'swiftc', '-O']
    for name in FRAMEWORKS:
        command += ['-framework', name]
    # M3 起 macapp 源码依赖 QuickJS 桥接：导入桥接头并链接 QuickJS 静态库
    command += ['-import-objc-header', str(source / 'macapp/AuroraQuickJS.h')]
    qjs = source / '.build/quickjs/libquickjs.a'
    if not qjs.exists():
        raise SystemExit('缺少 %s，请先运行 macapp/build.sh 构建 QuickJS' % qjs)
    command += [str(p) for p in sorted((source / 'macapp').glob('*.swift')) if p.name != 'main.swift']
    binary = contents / 'MacOS/Aurora'
    command += [str(ROOT / 'tests/ui/ChromeSmoke.swift'), '-o', str(binary), str(qjs)]
    with (out / 'build.log').open('w') as log:
        subprocess.run(command, cwd=source, stdout=log, stderr=subprocess.STDOUT, check=True)
    subprocess.run(['codesign', '--force', '--deep', '--sign', '-', str(app)], capture_output=True, check=True)
    env = dict(os.environ, AURORA_SELFTEST='1', AURORA_NATIVE_RENDER='0', AURORA_UI_OUT=str(out))
    with (out / 'run.log').open('w') as log:
        result = subprocess.run([str(binary)], cwd=source, env=env, stdout=log, stderr=subprocess.STDOUT, timeout=120)
    print('Preview app:', app)
    print('Report:', out / 'ui-report.json')
    if (out / 'ui-report.json').exists():
        report = json.loads((out / 'ui-report.json').read_text())
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        raise RuntimeError('No UI report was produced; inspect run.log')
    return result.returncode


if __name__ == '__main__':
    raise SystemExit(main())
