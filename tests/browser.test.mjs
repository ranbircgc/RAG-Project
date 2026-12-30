import test,{before,after} from 'node:test';import assert from 'node:assert/strict';
import {createServer} from 'node:http';import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {createRagServer} from '../server.mjs';
import {docx,pdfFixture,scannedPdfFixture} from './fixtures.mjs';
const local={name:'qwen3:8b',digest:'a'.repeat(64),size:4_000_000_000};
const cloud={name:'gpt-oss:120b-cloud',digest:'b'.repeat(64),size:1024,remote_host:'https://ollama.com'};
const embed={name:'nomic-embed-text:latest',digest:'c'.repeat(64),size:200_000_000};
let mock,server,base,browser,traffic=[];
const listen=s=>new Promise(resolve=>s.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+s.address().port)));
const close=s=>new Promise(resolve=>s.close(resolve));
before(async()=>{
 mock=createServer(async(req,res)=>{
   let p='';for await(const c of req)p+=c;const data=p?JSON.parse(p):null;traffic.push({url:req.url,data});
   let result;
   if(req.url==='/api/tags')result={models:[local,cloud,embed]};
   else if(req.url==='/api/chat'){
     const q=JSON.parse(data.messages[1].content),source=q.sources[0];
     if(q.question.includes('slow'))await new Promise(r=>setTimeout(r,1200));
     const invalid=q.question.includes('fabricated');
     result={message:{content:JSON.stringify({answer:invalid?'bad [9]':'Answer from evidence [1]',citations:[{id:invalid?9:1,quote:invalid?'false quote':source.text.slice(0,30)}],insufficient:false})}};
   }else if(req.url==='/api/embed')result={embeddings:data.input.map(x=>/battery|recharge|atlas/i.test(x)?[1,0]:[0,1])};
   else{res.writeHead(404);res.end();return;}
   if(!res.destroyed){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(result));}
 });
 server=createRagServer({upstream:await listen(mock),timeoutMs:6000});base=await listen(server);
 const executablePath=process.env.CHROMIUM_EXECUTABLE||undefined;
 browser=await chromium.launch({headless:true,executablePath,args:['--no-sandbox']});
});
after(async()=>{await browser?.close();if(server)await close(server);if(mock)await close(mock);});
const txt=(name,text)=>({name,mimeType:'text/plain',buffer:Buffer.from(text)});
const sample=txt('handbook.txt','The Atlas battery calibration requires 17 cycles at room temperature. A slow battery test lasts 45 minutes. The fabricated battery status phrase is a test.');
async function ready(opts={}){
 const page=await browser.newPage(opts);const errors=[],external=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(!r.url().startsWith(base)&&!r.url().startsWith('blob:')&&!r.url().startsWith('data:'))external.push(r.url());});
 await page.goto(base);await page.waitForFunction(()=>document.querySelector('#model-button').textContent.includes('qwen3:8b'));
 return {page,errors,external};
}
async function lib(page,files){
 await page.locator('#hero-upload').click();await page.locator('#file-input').setInputFiles(files);
 await page.waitForFunction(()=>/added/.test(document.querySelector('#ingest-status').textContent));
}
async function ask(page,q){
 await page.locator('#query').fill(q);await page.locator('#send').click();
 await page.locator('#messages .message').last().waitFor({state:'attached'});
}
async function awaitAnswer(page,label){
 await page.waitForFunction(x=>document.querySelector('#messages .message:last-child .answer-label')?.textContent.includes(x),label);
}
async function selectExtractive(page){
 await page.locator('#model-button').click();await page.locator('#generation-model').selectOption('');await page.locator('#ollama-panel [data-close]').click();
}
function finish({errors,external}){assert.deepEqual(errors,[]);assert.deepEqual(external,[]);}
test('real desktop upload PDF+DOCX+TXT, duplicate detection, page citation and source selection',async()=>{
 const env=await ready(),{page}=env;
 try{
  await lib(page,[{name:'manual.pdf',mimeType:'application/pdf',buffer:pdfFixture()},{name:'schedule.docx',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',buffer:docx},sample,txt('duplicate.txt',sample.buffer.toString()),txt('bad.bin','invalid binary type')]);
  assert.match(await page.locator('#ingest-status').innerText(),/3 added, 1 identical/);
  assert.match(await page.locator('#ingest-errors').innerText(),/bad.bin/);
  await page.getByRole('checkbox',{name:'Include handbook.txt'}).uncheck();
  await page.getByRole('checkbox',{name:'Include schedule.docx'}).uncheck();
  await page.locator('#library-panel [data-close]').click();await selectExtractive(page);
  await ask(page,'How many cycles does the Atlas battery require?');await awaitAnswer(page,'EXTRACTIVE EVIDENCE');
  assert.match(await page.locator('.citation-row').innerText(),/manual.pdf · p. 2/);
  await page.locator('.citation-row button').first().click();
  assert.match(await page.locator('#citation-text').innerText(),/Atlas battery requires 17 cycles/);
  await page.locator('#citation-panel [data-close]').click();
  await page.locator('#source-button').click();await page.locator('#select-all').click();await page.locator('#library-panel [data-close]').click();
  await ask(page,'Orion launch date');await awaitAnswer(page,'EXTRACTIVE EVIDENCE');
  assert.match(await page.locator('.citation-row').last().innerText(),/schedule.docx/);
  finish(env);
 }finally{await page.close();}
});
test('real local mock generation validates citation, rejects fabricated output, abstains without inference',async()=>{
 const env=await ready(),{page}=env;
 try{
  await lib(page,[sample]);await page.locator('#library-panel [data-close]').click();
  await ask(page,'Atlas battery calibration');await awaitAnswer(page,'QUOTES CHECKED');
  assert.match(await page.locator('.answer').last().innerText(),/Answer from evidence \[1\]/);
  await page.locator('.citation-row button').last().click();assert.match(await page.locator('#citation-quote').innerText(),/Matched model quote/);await page.locator('#citation-panel [data-close]').click();
  await ask(page,'fabricated battery');await awaitAnswer(page,'EXTRACTIVE FALLBACK');
  assert.match(await page.locator('.answer').last().innerText(),/original evidence/);
  const before=traffic.filter(t=>t.url==='/api/chat').length;
  await ask(page,'Who invented gyroscope?');await awaitAnswer(page,'NO EVIDENCE');
  assert.equal(traffic.filter(t=>t.url==='/api/chat').length,before);
  finish(env);
 }finally{await page.close();}
});
test('real hybrid UI indexes once, retrieves semantic-only match and exposes diagnostics',async()=>{
 const env=await ready(),{page}=env;
 try{
  await lib(page,[sample,txt('printer.txt','The laser printer uses cyan toner.')]);await page.locator('#library-panel [data-close]').click();
  await page.locator('#model-button').click();await page.locator('#generation-model').selectOption('');await page.locator('#embedding-model').selectOption(embed.name);await page.locator('#ollama-panel [data-close]').click();
  const start=traffic.filter(t=>t.url==='/api/embed').length;
  await ask(page,'recharge');await awaitAnswer(page,'EXTRACTIVE EVIDENCE');
  assert.match(await page.locator('.citation-row').last().innerText(),/handbook.txt/);
  await page.locator('.show-trace').last().click();assert.match(await page.locator('#diagnostics').innerText(),/Hybrid BM25 \+ semantic/);await page.locator('#analytics-panel [data-close]').click();
  const first=traffic.filter(t=>t.url==='/api/embed').length;assert.equal(first-start,2);
  await ask(page,'Atlas');await awaitAnswer(page,'EXTRACTIVE EVIDENCE');assert.equal(traffic.filter(t=>t.url==='/api/embed').length-first,1);
  finish(env);
 }finally{await page.close();}
});
test('cloud is opt-in per query, decline produces local evidence without cloud call',async()=>{
 const env=await ready(),{page}=env;
 try{
  await lib(page,[sample]);await page.locator('#library-panel [data-close]').click();
  await page.locator('#model-button').click();await page.locator('#generation-model').selectOption(cloud.name);await page.locator('#ollama-panel [data-close]').click();
  const before=traffic.filter(t=>t.data?.model===cloud.name).length;
  await ask(page,'Atlas battery');await page.getByRole('button',{name:'Use local evidence'}).click();await awaitAnswer(page,'LOCAL EVIDENCE');
  assert.equal(traffic.filter(t=>t.data?.model===cloud.name).length,before);
  await ask(page,'Atlas battery');await page.getByRole('button',{name:'Allow this question'}).click();await awaitAnswer(page,'CLOUD · QUOTES CHECKED');
  assert.equal(traffic.filter(t=>t.data?.model===cloud.name).length,before+1);
  finish(env);
 }finally{await page.close();}
});
test('mobile layout keeps source and diagnostics controls, export and new conversation work',async()=>{
 const env=await ready({viewport:{width:390,height:844},isMobile:true,hasTouch:true});const {page}=env;
 try{
  assert.ok(await page.locator('#mobile-library').isVisible());assert.ok(await page.locator('#mobile-diagnostics').isVisible());
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.locator('#mobile-library').click();await page.locator('#file-input').setInputFiles([sample]);await page.waitForFunction(()=>/1 added/.test(document.querySelector('#ingest-status').textContent));
  await page.locator('#library-panel [data-close]').click();await selectExtractive(page);
  await ask(page,'Atlas battery');await awaitAnswer(page,'EXTRACTIVE EVIDENCE');
  const downloadPromise=page.waitForEvent('download');await page.locator('#export-chat').click();const download=await downloadPromise;
  const path=await download.path(),report=JSON.parse(readFileSync(path,'utf8'));assert.equal(report.conversation.length,1);assert.equal(report.conversation[0].evidence[0].name,'handbook.txt');
  await page.locator('#mobile-new').click();assert.ok(await page.locator('#hero').isVisible());assert.equal(await page.locator('#mobile-count').innerText(),'1');
  finish(env);
 }finally{await page.close();}
});
test('user can stop generation without stale model answer appearing',async()=>{
 const env=await ready(),{page}=env;
 try{
  await lib(page,[sample]);await page.locator('#library-panel [data-close]').click();
  await ask(page,'slow battery');await page.getByText('Generating from 1 passages…').waitFor();
  await page.locator('#stop').click();await awaitAnswer(page,'STOPPED');
  assert.match(await page.locator('.answer').last().innerText(),/Question stopped/);finish(env);
 }finally{await page.close();}
});
test('offline first run still supports extractive evidence without starting Ollama',async()=>{
 const offline=createRagServer({upstream:'http://127.0.0.1:1',timeoutMs:2000}),url=await listen(offline),page=await browser.newPage();
 try{
  await page.goto(url);await page.waitForFunction(()=>!document.querySelector('#send').disabled);
  assert.match(await page.locator('#model-button').innerText(),/Extractive search/);
  await lib(page,[sample]);await page.locator('#library-panel [data-close]').click();
  await ask(page,'Atlas battery');await awaitAnswer(page,'EXTRACTIVE EVIDENCE');
  assert.match(await page.locator('.answer').last().innerText(),/17 cycles/);
 }finally{await page.close();await close(offline);}
});
test('optional linked evidence appears with inspectable cross-document rationale',async()=>{
 const env=await ready(),{page}=env;
 try{
  await lib(page,[txt('battery.txt','Battery calibration follows protocol XR-17.'),txt('protocol.txt','XR-17 requires two independent reviews before operation.'),txt('fridge.txt','The refrigerator is white.')]);
  await page.locator('#library-panel [data-close]').click();
  await page.locator('#model-button').click();await page.locator('#generation-model').selectOption('');await page.locator('#linked-evidence').check();await page.locator('#ollama-panel [data-close]').click();
  await ask(page,'battery calibration');await awaitAnswer(page,'EXTRACTIVE EVIDENCE');
  assert.match(await page.locator('.citation-row').last().innerText(),/protocol.txt/);
  await page.locator('.show-trace').last().click();assert.match(await page.locator('#diagnostics').innerText(),/Linked from battery.txt through xr-17/);await page.locator('#analytics-panel [data-close]').click();
  finish(env);
 }finally{await page.close();}
});

test('OCR image and scanned PDF produce searchable evidence with OCR provenance',async()=>{
 const calls=[];const isolated=createRagServer({upstream:await listenAlias(),ocr:async()=>{calls.push(true);return {text:'Neptune inspection requires 27 hours.',confidence:.93,engine:'Test OCR'};}}),url=await listen(isolated),page=await browser.newPage();
 try{
  await page.goto(url);await page.waitForFunction(()=>!document.querySelector('#send').disabled);
  const img=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=1200;c.height=480;const x=c.getContext('2d');x.fillStyle='white';x.fillRect(0,0,c.width,c.height);x.fillStyle='black';x.font='50px sans-serif';x.fillText('Neptune inspection requires 27 hours.',40,100);return {png:c.toDataURL('image/png').split(',')[1],jpeg:c.toDataURL('image/jpeg').split(',')[1]};});
  await page.locator('#hero-upload').click();
  await page.locator('#file-input').setInputFiles([{name:'scan.png',mimeType:'image/png',buffer:Buffer.from(img.png,'base64')},{name:'scan.pdf',mimeType:'application/pdf',buffer:scannedPdfFixture(Buffer.from(img.jpeg,'base64'))}]);
  await page.waitForFunction(()=>document.querySelector('#ingest-status').textContent.includes('2 added'));
  assert.equal(calls.length,2);assert.match(await page.locator('#source-list').innerText(),/OCR 1/);
  await page.getByRole('checkbox',{name:'Include scan.png'}).uncheck();
  await page.locator('#library-panel [data-close]').click();await selectExtractive(page);
  await ask(page,'Neptune inspection');await awaitAnswer(page,'EXTRACTIVE EVIDENCE');
  assert.match(await page.locator('.citation-row').innerText(),/scan.pdf · p. 1 · OCR/);
  await page.locator('.citation-row button').first().click();
  assert.match(await page.locator('#citation-location').innerText(),/PDF page 1.*OCR Test OCR 93%/);
  assert.match(await page.locator('#citation-text').innerText(),/27 hours/);
 }finally{await page.close();await close(isolated);}
});
function listenAlias(){return Promise.resolve('http://127.0.0.1:'+mock.address().port);}

// Guard the local editorial theme against contrast and responsive regressions.
test('editorial theme keeps readable palette, visible focus and bounded layout',async()=>{
 const env=await ready({viewport:{width:1440,height:900}}),{page}=env;
 try{
  const contrast=await page.evaluate(()=>{
   const color=(selector,property='color')=>getComputedStyle(document.querySelector(selector))[property].match(/\d+(?:\.\d+)?/g).slice(0,3).map(Number);
   const luminance=rgb=>rgb.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
   const ratio=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)};
   return [ratio(color('.hero-copy'),color('body','backgroundColor')),ratio(color('.hero h1 span'),color('body','backgroundColor')),ratio(color('.hero-actions .primary'),color('.hero-actions .primary','backgroundColor')),ratio(color('.sidebar-bottom'),color('.sidebar','backgroundColor'))];
  });
  assert.ok(contrast.every(x=>x>=4.5),JSON.stringify(contrast));
  await page.locator('#hero-upload').focus();const outline=await page.locator('#hero-upload').evaluate(x=>getComputedStyle(x).outlineWidth);assert.equal(outline,'3px');
  for(const width of [320,390,768,1024,1440]){
   await page.setViewportSize({width,height:844});
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.querySelector('.chat-area').scrollWidth<=document.querySelector('.chat-area').clientWidth&&document.querySelector('.composer').getBoundingClientRect().right<=innerWidth+1),`horizontal overflow at ${width}`);
  }
  finish(env);
 }finally{await page.close();}
});

test('stop import cancels active OCR, retains completed files and permits retry',async()=>{
 let started=false,aborted=false,calls=0;
 const isolated=createRagServer({upstream:await listenAlias(),ocr:async(_bytes,signal)=>{
  calls++;if(calls>1)return {text:'Neptune inspection requires 27 hours.',confidence:.93,engine:'Test OCR'};
  started=true;
  return new Promise((resolve,reject)=>{const timer=setTimeout(()=>resolve({text:'Should not be indexed',confidence:.93,engine:'Test OCR'}),5000);
    signal.addEventListener('abort',()=>{aborted=true;clearTimeout(timer);reject(Error('cancelled'));},{once:true});});
 }}),url=await listen(isolated),page=await browser.newPage();
 try{
  await page.goto(url);await page.waitForFunction(()=>!document.querySelector('#send').disabled);
  const data=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=800;c.height=250;const ctx=c.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,c.width,c.height);ctx.font='35px sans-serif';ctx.fillStyle='black';ctx.fillText('Neptune inspection requires 27 hours.',12,55);return c.toDataURL('image/jpeg').split(',')[1]});
  const scan={name:'scan.pdf',mimeType:'application/pdf',buffer:scannedPdfFixture(Buffer.from(data,'base64'))};
  await page.locator('#hero-upload').click();
  await page.locator('#file-input').setInputFiles([sample,scan,txt('unstarted.txt','Unstarted file should not be indexed.')]);
  for(let i=0;i<100&&!started;i++)await new Promise(r=>setTimeout(r,30));assert.ok(started);
  await page.locator('#cancel-ingest').click();
  await page.waitForFunction(()=>document.querySelector('#ingest-status').textContent.includes('Import stopped. 1 added'));
  assert.equal(await page.locator('#source-list .source').count(),1);
  assert.match(await page.locator('#source-list').innerText(),/handbook.txt/);
  for(let i=0;i<100&&!aborted;i++)await new Promise(r=>setTimeout(r,20));assert.ok(aborted,'OCR server should see abort');
  assert.equal(await page.locator('#ingest-errors li').count(),0);
  await page.locator('#file-input').setInputFiles([scan]);
  await page.waitForFunction(()=>document.querySelector('#ingest-status').textContent==='1 added.');
  assert.equal(await page.locator('#source-list .source').count(),2);
  assert.equal(calls,2);
 }finally{await page.close();await close(isolated);}
});

test('source checkbox retains keyboard focus when toggled',async()=>{
 const env=await ready(),{page}=env;
 try{
  await lib(page,[sample,txt('schedule.txt','Orion launches in October.')]);
  const first=page.getByRole('checkbox',{name:'Include handbook.txt'});await first.focus();
  await page.keyboard.press('Space');assert.equal(await first.isChecked(),false);
  assert.equal(await first.evaluate(x=>document.activeElement===x),true);
  await page.keyboard.press('Space');assert.equal(await first.isChecked(),true);
  assert.equal(await first.evaluate(x=>document.activeElement===x),true);
  finish(env);
 }finally{await page.close();}
});
