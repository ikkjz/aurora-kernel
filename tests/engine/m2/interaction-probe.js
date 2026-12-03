(async function () {
  const e = AuroraApp.engine, V = Aurora.Visual, checks = [];
  function check(name, value, details) { checks.push({ name, passed: !!value, details }); if (!value) throw new Error(name + ': ' + JSON.stringify(details)); }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const id = key => e.findElementById(key);
  const text = node => node.nodeType === 3 ? node.data : (node.children || []).map(text).join('');
  async function idle() { await e.whenIdle(20000); await sleep(40); await e.whenIdle(); }
  function targetRect(el) {
    let r = el._box && V.rect(el._box,e);
    if (r && r.w > 2 && r.h > 2) return r;
    let found;
    (function walk(box) { for (const line of box.lines || []) for (const f of line.fragments) {
      if ((f.chain||[]).some(b=>b.element===el) || f.node && f.node.parent===el) found=V.fragmentRect(box,f,line,e);
    } for (const child of box.children) walk(child); })(e.layoutResult.rootBox);
    return found || r;
  }
  async function click(key, options) {
    const el=id(key); check('target exists '+key,!!el);
    e.scrollIntoView(el); await idle();
    const r=targetRect(el), canvas=e.canvas.getBoundingClientRect();
    check('target visible '+key,r && r.w>0 && r.h>0 && r.y>=0 && r.y<e.viewport.height,r);
    const x=(r.x+Math.min(r.w/2,12))*canvas.width/e.viewport.width+canvas.left;
    const y=(r.y+r.h/2)*canvas.height/e.viewport.height+canvas.top;
    await AuroraM2Native.click(x,y,options); await idle();
  }
  try {
    check('custom renderer',!!e.doc && !e._fallbackUsed);
    await click('top'); check('z-index top activation',id('top')._checked && !id('bottom')._checked,
      {top:id('top')._checked,bottom:id('bottom')._checked,focus:e.focusElement&&e.focusElement.id,pressed:e._pressedElement&&e._pressedElement.id});
    await click('checkLabel');
    check('label activation',id('check')._checked,{
      labelFor:(id('checkLabel').attributes||{}).for||'',
      pressed:e._pressedElement&&(e._pressedElement.id||e._pressedElement.tagName),
      focus:e.focusElement&&e.focusElement.id,
      paintPending:!!e._paintRAF,
      hit:(function(){const r=targetRect(id('checkLabel'));if(!r)return null;
        const h=e.hitAt(r.x+Math.min(r.w/2,12),r.y+r.h/2);
        return h?{tag:h.element.tagName,id:h.element.id||''}:null;})()
    });
    await click('radio2'); check('exclusive radio',id('radio2')._checked && !id('radio1')._checked);
    await click('choice');
    check('host select popup',!!e._selectPopup); e.closeSelect();
    e.canvas.focus(); await AuroraM2Native.key({keyCode:125,characters:''}); await idle();
    check('select keyboard',id('choice')._selectedIndex===1,id('choice')._selectedIndex);
    await click('query');
    for (const ch of 'test') await AuroraM2Native.key({keyCode:0,characters:ch});
    await idle(); check('native text input',id('query')._value==='test',id('query')._value);
    const before=e.getStats().metrics;
    for(let i=0;i<105;i++) { await AuroraM2Native.key({keyCode:0,characters:'x'}); await idle(); }
    const after=e.getStats().metrics;
    check('editing no style/layout',after.stylePasses===before.stylePasses && after.layoutPasses===before.layoutPasses,{before,after});
    const samples=e.getStats().inputSamples.slice(-100).sort((a,b)=>a-b);
    check('input sample count',samples.length===100);
    const p95=samples[94];
    checks.push({name:'editing p95 <=50ms',passed:p95<=50,details:{p95,samples:samples.length,measurement:'engine paint completion; not hardware presentation'}});
    await click('reset'); check('reset restores defaults',id('query')._value==='' && !id('check')._checked && id('radio1')._checked);
    await click('submit'); check('required prevents navigation',e.url.includes('/interaction') && !!id('query')._validationMessage);
    await click('query'); for(const ch of 'abc') await AuroraM2Native.key({keyCode:0,characters:ch}); await idle();
    const url=e.url;
    await click('submit');
    check('POST response custom rendered',e._requestMethod==='POST' && !!id('payload'),e.shellState());
    const response=JSON.parse(text(id('payload')));
    check('POST server payload',response.method==='POST' && response.fields.q[0]==='abc' && response.fields.go[0]==='send',response);
    await AuroraM2Native.shell('back'); await idle();
    check('native back state',e.url===url && id('query')._value==='abc',e.shellState());
    await AuroraM2Native.shell('forward'); await idle();
    check('native forward snapshot',e._requestMethod==='POST' && !!id('payload'));
    const confirm=window.confirm;window.confirm=()=>false;
    const gen=e._navigationGen; await e.reload(); window.confirm=confirm;
    check('POST reload cancellation',gen===e._navigationGen);
    await AuroraM2Native.shell('back'); await idle();
    const scroll=id('scroll')._box;
    const c=V.rect(scroll,e), canvas=e.canvas.getBoundingClientRect();
    e.canvas.dispatchEvent(new WheelEvent('wheel',{clientX:canvas.left+c.x+5,clientY:canvas.top+c.y+5,deltaX:60,deltaY:90,bubbles:true,cancelable:true}));
    await idle(); check('nested diagonal scroll',scroll.scrollX===60 && scroll.scrollY===90,{x:scroll.scrollX,y:scroll.scrollY});
    e.scheduleRefresh('fixture hover recascade'); await idle();
    check('nested scroll survives refresh',id('scroll')._box.scrollY===90 && id('scroll')._box.scrollX===60);
    const start=e.getStats().metrics;
    e.scrollTo(100); await idle();
    const finish=e.getStats().metrics;
    check('scroll no style/layout',start.stylePasses===finish.stylePasses && start.layoutPasses===finish.layoutPasses);
    await click('fragment'); check('fragment URL and scrolling',e.url.endsWith('#anchor') && e.scrollY>0,e.shellState());
    await click('link'); check('visible native link navigation',e.url.includes('/destination?encoded=%25&a=1#section'),e.url);
    check('all custom path',!e._fallbackUsed);
    return {passed:checks.every(c=>c.passed),checks,metrics:e.getStats(),inputDelivery:'AppKit click/key; DOM synthetic wheel',manualIME:'not-tested'};
  } catch(error) { checks.push({name:'scenario exception',passed:false,details:String(error.stack||error)});return {passed:false,checks,stats:e.getStats()}; }
})()
