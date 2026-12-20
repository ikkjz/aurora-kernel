#!/usr/bin/env node
/* M2 布局/命中差分：生产解析、样式和布局，文本测量使用确定性测试替身。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const c = { console, URL, performance, navigator: {}, setTimeout, clearTimeout };
c.window = c; vm.createContext(c);
for (const name of ['entities','html-parser','css-parser','selectors','style','forms','visual-tree','layout']) {
  vm.runInContext(fs.readFileSync(path.join(root, 'js', name + '.js'), 'utf8'), c, { filename: name });
}
const A = c.Aurora;
const engine = { viewport: {width:800,height:600}, measureCtx: {measureText: s => ({width:Array.from(s).length*8})},
  getImageSize: () => ({w:0,h:0}), scrollX:0,scrollY:0,docGen:1 };
function make(html, css='') {
  const doc = A.HTML.parse(html);
  A.Style.computeAll(doc,[A.CSS.parse('body{margin:0}'+css)],engine.viewport,{hover:new Set()});
  A.Forms.initialize(doc);
  return {doc,result:A.Layout.layout(doc,engine)};
}
function id(doc,key) {
  let found; (function walk(n){if(n.id===key)found=n;for(const x of n.children||[])walk(x)})(doc);return found;
}
function boxes(b) {
 const round = n => typeof n === 'number' ? Math.round(n*1e6)/1e6 : n;
 // text 占位盒不参与几何，实际文字坐标位于所属行的 fragments；两者都比较有效字段。
 const own = b.type === 'text' ? [] : [[b.type,b.x,b.y,b.w,b.h,b.contentW,b.contentH].map(round)];
 const lines = (b.lines||[]).flatMap(line => (line.fragments||[]).map(f => ['fragment',f.kind,f.text||'',f.x,f.y,f.w,f.h||0].map(round)));
 return [...own,...lines,...b.children.flatMap(boxes)];
}
let passed=0;
function test(name,fn){fn();passed++;console.log('PASS '+name)}
test('incremental reuses actual clean boxes and equals full geometry',()=>{
 const {doc,result}=make('<main>'+Array.from({length:80},(_,i)=>`<div id="b${i}">line ${i}</div>`).join('')+'</main>');
 const clean=id(doc,'b70')._box;
 id(doc,'b5').children[0].data='a long text '.repeat(30);
 const inc=A.Layout.incremental(result,doc,engine,[id(doc,'b5')]);
 assert.equal(inc.incremental.used,true);
 assert.equal(id(doc,'b70')._box,clean);
 assert.ok(inc.incremental.visited<inc.boxCount/2);
 const expected=boxes(inc.rootBox);
 const full=A.Layout.layout(doc,engine);
 assert.deepEqual(JSON.parse(JSON.stringify(expected)),JSON.parse(JSON.stringify(boxes(full.rootBox))));
 assert.equal(inc.docHeight,full.docHeight);
});
test('complex layouts have an explicit full fallback',()=>{
 const {doc,result}=make('<div id="root"><div id="item">one</div></div>','#root{display:flex}');
 id(doc,'item').children[0].data='two';
 const next=A.Layout.incremental(result,doc,engine,[id(doc,'item')]);
 assert.equal(next.incremental.used,false);assert.match(next.incremental.reason,/unsupported/);
});
test('untracked changes cannot leak through incremental reuse',()=>{
 const {doc,result}=make('<div id="a">a</div><div id="b">b</div>');
 id(doc,'b').children[0].data='changed';
 const next=A.Layout.incremental(result,doc,engine,[id(doc,'a')]);
 assert.equal(next.incremental.used,false);assert.match(next.incremental.reason,/untracked/);
});
test('viewport changes force full layout',()=>{
 const {doc,result}=make('<div id="a">a</div>');engine.viewport.width=700;
 const next=A.Layout.incremental(result,doc,engine,[id(doc,'a')]);
 assert.equal(next.incremental.used,false);engine.viewport.width=800;
});
test('paint order determines top overlapping hit and pointer exclusion',()=>{
 const {doc,result}=make('<a id="top" href="/a">top</a><a id="bottom" href="/b">bottom</a>',
  'a{position:absolute;left:10px;top:10px;display:block;width:120px;height:40px}#top{z-index:9}#bottom{z-index:1}');
 assert.equal(A.Layout.hitTest(result.rootBox,20,20,engine).element,id(doc,'top'));
 id(doc,'top')._style.pointerEvents='none';
 for(const n of id(doc,'top').children)n._style=id(doc,'top')._style;
 assert.equal(A.Layout.hitTest(result.rootBox,20,20,engine).element,id(doc,'bottom'));
});
test('nested scroll persists and clamps across layout',()=>{
 const {doc,result}=make('<div id="outer"><div>long</div></div>','#outer{width:100px;height:50px;overflow:auto}#outer div{height:400px;width:300px}');
 const el=id(doc,'outer');el._box.scrollY=150;el._box.scrollX=70;
 A.Layout.layout(doc,engine);assert.equal(el._box.scrollY,150);assert.equal(el._box.scrollX,70);
 el.children[0]._style.height='60px';A.Layout.layout(doc,engine);assert.ok(el._box.scrollY<=10);
});
test('flex min-content floors freeze and redistribute without CJK overflow',()=>{
 const {doc}=make('<div id="fit"><div id="a">苹果</div><div id="b">香蕉牛奶</div><div id="c">橙</div></div><div id="row"><div id="fixed">很长的内容很长的内容</div><div id="rest">其余</div></div>',
  '#fit{display:flex;float:left}#fit>div{width:100%}#row{display:flex;width:400px;clear:both}#fixed{width:100px;flex-shrink:1;white-space:nowrap}#rest{flex:1}');
 const fit=id(doc,'fit')._box;
 const total=['a','b','c'].reduce((sum,key)=>sum+id(doc,key)._box.w,0);
 assert.ok(total<=fit.contentW+0.01,{total,contentW:fit.contentW});
 assert.equal(Math.round(id(doc,'fixed')._box.contentW),100);
 assert.equal(Math.round(id(doc,'rest')._box.contentW),300);
});
test('grid-auto-rows sizes implicit rows and stretches auto-height items',()=>{
 const {doc}=make('<div id="g">'+'<div></div>'.repeat(4)+'</div>',
  '#g{display:grid;grid-template-columns:100px 100px;grid-auto-rows:40px;width:200px}');
 const g=id(doc,'g');
 assert.equal(g._style.gridAutoRows,'40px');
 assert.equal(g._box.h,80);
 assert.deepEqual(JSON.parse(JSON.stringify(g.children.map(c=>[c._box.x,c._box.y,c._box.w,c._box.h]))),[
   [0,0,100,40],[100,0,100,40],[0,40,100,40],[100,40,100,40]
 ]);
});
test('grid-auto-rows cycles a track list and combines row/column gaps',()=>{
 const {doc}=make('<div id="g">'+'<div></div>'.repeat(5)+'</div>',
  '#g{display:grid;grid-template-columns:repeat(3,100px);grid-auto-rows:20px 30px;gap:10px 5px;width:310px}');
 const g=id(doc,'g');
 assert.deepEqual(JSON.parse(JSON.stringify(g.children.map(c=>c._box.y))),[0,0,0,30,30]);
 assert.deepEqual(JSON.parse(JSON.stringify(g.children.slice(0,3).map(c=>c._box.x))),[0,105,210]);
 assert.deepEqual(JSON.parse(JSON.stringify(g.children.map(c=>c._box.h))),[20,20,20,30,30]);
 assert.equal(g._box.h,60);
});
test('grid-auto-columns fills implicit columns from explicit placement',()=>{
 const {doc}=make('<div id="g"><div id="a" style="grid-column:2"></div><div id="b" style="grid-column:3"></div></div>',
  '#g{display:grid;grid-template-columns:60px;grid-auto-columns:40px 30px;grid-auto-rows:10px;width:130px}#g>div{height:10px}');
 const g=id(doc,'g');
 assert.equal(g._box.w,130);
 assert.deepEqual(JSON.parse(JSON.stringify([id(doc,'a')._box.x,id(doc,'a')._box.w,id(doc,'b')._box.x,id(doc,'b')._box.w])),[60,40,100,30]);
 assert.equal(id(doc,'a')._box.h,10);
});
test('grid stretch keeps an explicitly sized item height',()=>{
 const {doc}=make('<div id="g"><div id="a"></div></div>',
  '#g{display:grid;grid-template-columns:80px;grid-auto-rows:40px;width:80px}#a{height:12px}');
 assert.equal(id(doc,'a')._box.h,12);
 assert.equal(id(doc,'a')._box.y,0);
});
console.log(JSON.stringify({suite:'M2 layout-unit',passed,failed:0,measurement:'deterministic mock; no visual pixel claim'}));
