(async function () {
 const e=AuroraApp.engine, A=Aurora, checks=[];
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 function check(name,passed,details){checks.push({name,passed:!!passed,details});if(!passed)throw new Error(name+': '+JSON.stringify(details));}
 const id=key=>e.findElementById(key);
 const base=new URL(e.url).origin;
 const page=(body,css='')=>'<!doctype html><html><head><style>body{margin:0;font:16px sans-serif}'+css+'</style></head><body>'+body+'</body></html>';
 async function load(body,css=''){await e.load(page(body,css),base+'/rendering',{_sandboxed:true});await e.whenIdle();}
 function pixels(){return e.ctx.getImageData(0,0,e.canvas.width,e.canvas.height).data.slice();}
 function equal(a,b){if(a.length!==b.length)return false;for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false;return true;}
 try {
  await load('<main>'+Array.from({length:60},(_,i)=>'<div id="b'+i+'">line '+i+'</div>').join('')+'</main>');
  const clean=id('b50')._box;
  id('b2').children[0].data='long line '.repeat(70);
  e.relayout([id('b2')]);await e.whenIdle();
  const inc=e.layoutResult.incremental, first=pixels(), height=e.layoutResult.docHeight;
  check('incremental actual reuse',inc.used && inc.visited<e.stats.boxes/2 && id('b50')._box===clean,inc);
  e.relayout();await e.whenIdle();
  check('incremental pixel parity',equal(first,pixels()) && Math.abs(height-e.layoutResult.docHeight)<0.001,{height,full:e.layoutResult.docHeight});
  await load('<div id="a">one</div>','#a{display:flex}');
  e.relayout([id('a')]);check('complex full fallback',!e.layoutResult.incremental.used && !!e.layoutResult.incremental.reason,e.layoutResult.incremental);
  await load('<input id="back" type="checkbox"><input id="front" type="checkbox">',
   'input{position:absolute;left:30px;top:30px;width:25px;height:25px}#front{z-index:9}#back{z-index:1}');
  check('visual top hit',e.hitAt(40,40).element===id('front'));
  id('front').attributes.style='pointer-events:none';e.refresh();await e.whenIdle();
  check('pointer excluded',e.hitAt(40,40).element===id('back'));
  await load('<div id="clip"><input id="outside" type="checkbox"></div>',
   '#clip{width:60px;height:40px;overflow:hidden;position:relative}input{position:absolute;left:100px;top:10px;width:20px;height:20px}');
  check('clipped target excluded',e.hitAt(110,20)?.element!==id('outside'));
  await load('<div id="container"><input id="fixed" type="checkbox"><div style="height:1200px">content</div></div>',
   '#fixed{position:fixed;left:10px;top:10px;width:24px;height:24px}');
  e.scrollTo(150);await e.whenIdle();check('fixed hit after scroll',e.hitAt(20,20).element===id('fixed'));
  await load('<div id="parent"><input id="sticky" type="checkbox"><div style="height:1400px">content</div></div>',
   '#sticky{position:sticky;top:0;width:24px;height:24px;display:block}');
  e.scrollTo(120);await e.whenIdle();const r=A.Visual.rect(id('sticky')._box,e);
  check('sticky hit after scroll',r.y===0 && e.hitAt(r.x+10,r.y+10).element===id('sticky'),r);
  await load('<div id="animated">Animation</div>','@keyframes move{from{opacity:0.2;transform:translateX(0px)}to{opacity:1;transform:translateX(100px)}}#animated{animation:move 10s linear forwards;width:160px;height:40px;background:red}');
  check('CSS keyframe timeline active',e.timeline.active && e.timeline.records.size===1);
  const counters={...e.invalidation.counters};await pause(90);
  check('paint-only animation no layout',e.invalidation.counters.layoutPasses===counters.layoutPasses);
  e.setActive(false);const paints=e._paintCount;await pause(150);
  check('background timeline no paints',e._paintCount===paints && !e._transitionRAF);
  e.setActive(true);await e.whenIdle();check('timeline resumes',e.timeline.active);
  e.timeline.reducedMotion=true;e.tickTransitions();await e.whenIdle();
  check('reduced motion settles',!e.timeline.active);
  e.timeline.reducedMotion=false;
  await load('<div id="transition">resize</div>','#transition{height:30px;transition:height 30ms linear}');
  id('transition').attributes.style='height:70px';e.scheduleRefresh();await e.whenIdle();await pause(150);await e.whenIdle();
  check('transition final geometry',Math.abs(id('transition')._box.h-70)<0.01,id('transition')._box.h);
  const old=e.navigate(base+'/slow');await pause(30);await e.navigate(base+'/destination');await old;await e.whenIdle();
  check('stale navigation cannot commit',e.url.endsWith('/destination') && !e._loadError,e.shellState());
  await e.navigate(base+'/echo?x=%E4%B8%AD%E6%96%87&x=two');await e.whenIdle();
  const payload=JSON.parse((function text(n){return n.nodeType===3?n.data:(n.children||[]).map(text).join('')})(id('payload')));
  check('GET Unicode repeated names',payload.method==='GET'&&payload.fields.x[0]==='中文'&&payload.fields.x[1]==='two',payload);
  return {passed:checks.every(x=>x.passed),checks,stats:e.getStats(),limitations:['Pixel parity tested on deterministic native-host fixtures; no WebKit-reference pixel tolerance claim.']};
 }catch(error){checks.push({name:'scenario exception',passed:false,details:String(error.stack||error)});return {passed:false,checks,stats:e.getStats()};}
})()
