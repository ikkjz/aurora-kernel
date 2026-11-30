await settle(25000);
await sleep(500);
const m = await settle();
const img = await nativePixels();
const ref = referencePixels(img.width, img.height);
const ids = ['latin', 'cjk', 'emoji', 'arabic', 'bold', 'italic', 'spaced', 'liga', 'web', 'system'];
const regions = {};
ids.forEach(function (id) {
  const r = rectOf(id);
  const diff = compare(img, ref, 64, r);
  let ink = 0;
  const dpr = e.dpr || 1;
  for (let y = Math.floor(r.y * dpr); y < Math.ceil((r.y + r.h) * dpr); y += 2) {
    for (let x = Math.floor(r.x * dpr); x < Math.ceil((r.x + r.w) * dpr); x += 2) {
      const i = (y * img.width + x) * 4;
      if (img.data[i] < 160 || img.data[i + 1] < 160 || img.data[i + 2] < 160) ink++;
    }
  }
  regions[id] = { ratio: diff.ratio, maxDelta: diff.maxDelta, ink: ink };
  check('glyphs painted: ' + id, ink > 40, regions[id]);
  check('matches WebKit text raster: ' + id + ' (<4% pixels differ by >64)', diff.ratio < 0.04, regions[id]);
});
evidence.regions = regions;
evidence.textRuns = m.textRuns;
evidence.textMismatches = m.textMismatches;
evidence.maxTextDelta = m.maxTextDelta;
check('native and WebKit text advances agree (≤2% runs differ)', m.textRuns > 0 && m.textMismatches / m.textRuns <= 0.02, { runs: m.textRuns, mismatches: m.textMismatches, max: m.maxTextDelta });
check('web font registered natively', m.webFonts >= 1 && m.webFontFailures === 0, { webFonts: m.webFonts, failures: m.webFontFailures });
await N.saveSnapshot('text').catch(function () {});
return await finish();
