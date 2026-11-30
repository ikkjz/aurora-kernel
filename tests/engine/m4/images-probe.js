await settle(25000);
await sleep(400);
let m = await settle();
let img = await nativePixels();
const o = rectOf('orient'), a = rectOf('anim'), l = rectOf('large'), sv = rectOf('vectorimg');
check('EXIF orientation applied (top red, bottom blue)', near(pixelAt(img, o.x + 20, o.y + 18), [255, 0, 0], 40) && near(pixelAt(img, o.x + 20, o.y + 62), [0, 0, 255], 40),
  { top: pixelAt(img, o.x + 20, o.y + 18), bottom: pixelAt(img, o.x + 20, o.y + 62) });
check('SVG image rasterized', near(pixelAt(img, sv.x + 30, sv.y + 30), [0, 80, 255], 30), pixelAt(img, sv.x + 30, sv.y + 30));
check('large image drawn', !near(pixelAt(img, l.x + 100, l.y + 50), [255, 255, 255], 10));
check('large image decoded downsampled (<4 MB decoded)', m.imagePipeline.decodedBytes < 4 * 1048576, m.imagePipeline);
check('no image left undrawn after decode', m.lastMissingImages === 0, { lastMissing: m.lastMissingImages, total: m.missingImages });
const colors = [];
const ticks0 = m.animationTicks;
for (let i = 0; i < 4; i++) {
  await sleep(170);
  img = await nativePixels();
  colors.push(pixelAt(img, a.x + 40, a.y + 40).join(','));
}
m = await N.query('metrics');
evidence.animColors = colors;
check('animated GIF advances natively', new Set(colors).size >= 2 && m.animationTicks > ticks0, { colors: colors, ticks: m.animationTicks - ticks0 });
await N.saveSnapshot('images').catch(function () {});
return await finish();
