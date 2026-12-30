import test,{before,after} from 'node:test';import assert from 'node:assert/strict';import {createServer, request} from 'node:http';import {createRagServer} from '../server.mjs';
const local={name:'qwen3:8b',digest:'a'.repeat(64),size:4_000_000_000};
const cloud={name:'gpt-oss:120b-cloud',digest:'b'.repeat(64),size:1024,remote_host:'https://ollama.com'};
const embed={name:'nomic-embed-text:latest',digest:'c'.repeat(64),size:200_000_000};
const unknown={name:'unverified:latest',digest:'d'.repeat(64),size:12};
let mock,server,base,traffic=[];
const listen=s=>new Promise(resolve=>s.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+s.address().port)));
const close=s=>new Promise(resolve=>s.close(resolve));
before(async()=>{
 mock=createServer(async(req,res)=>{
   let p='';for await(const c of req)p+=c;const data=p?JSON.parse(p):null;traffic.push({url:req.url,data});
   let result;
   if(req.url==='/api/tags')result={models:[local,cloud,embed,unknown]};
   else if(req.url==='/api/chat')result={message:{content:'{"answer":"17 cycles [1]","citations":[{"id":1,"quote":"requires 17 cycles"}],"insufficient":false}'}};
   else if(req.url==='/api/embed')result={embeddings:data.input.map(()=>[1,0])};
   else{res.writeHead(404);res.end();return;}
   res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(result));
 });
 server=createRagServer({upstream:await listen(mock),timeoutMs:5000});base=await listen(server);
});
after(async()=>{await close(server);await close(mock);});
const post=(path,data,headers={})=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json','x-rag-request':'1',...headers},body:JSON.stringify(data)});
const payload={model:local.name,question:'How many cycles?',hits:[{citation:1,name:'source.pdf',page:2,text:'Atlas requires 17 cycles.'}]};
test('static entry point serves security headers and all scripts, hides internal files',async()=>{
 const r=await fetch(base);assert.equal(r.status,200);assert.match(r.headers.get('content-security-policy'),/connect-src 'self'/);
 for(const path of ['/app.js','/engine.mjs','/ingest.mjs','/styles.css','/vendor/pdf.mjs','/vendor/pdf.worker.mjs','/vendor/mammoth.js'])assert.equal((await fetch(base+path)).status,200,path);
 for(const path of ['/server.mjs','/.git/config','/package.json','/node_modules/mammoth/package.json','/vendor/wasm/..%2f..%2fpackage.json'])assert.equal((await fetch(base+path)).status,404,path);
});
test('rejects cross-origin requests, DNS rebinding, and missing browser header',async()=>{
 assert.equal((await post('/api/ollama/chat',payload,{origin:'https://attacker.invalid'})).status,403);
 assert.equal(await new Promise((resolve,reject)=>{const req=request(base+'/api/health',{headers:{host:'attacker.invalid'}},res=>{res.resume();resolve(res.statusCode);});req.on('error',reject);req.end();}),403);
 assert.equal((await post('/api/ollama/chat',payload,{'x-rag-request':''})).status,403);
});
test('rejects arbitrary Ollama routes, incorrect methods, query strings',async()=>{
 const before=traffic.length;
 for(const path of ['/api/ollama/delete','/api/ollama/pull','/api/ollama/create','/api/ollama/push'])assert.equal((await post(path,{})).status,404);
 assert.equal((await fetch(base+'/api/ollama/chat')).status,405);
 assert.equal((await fetch(base+'/api/ollama/tags?foo=bar')).status,400);
 assert.equal(traffic.length,before);
});
test('tags classify local/cloud/unknown from metadata, not client input',async()=>{
 const r=await fetch(base+'/api/ollama/tags');const p=await r.json();
 assert.deepEqual(p.models.map(m=>[m.name,m.location,m.embedding]),[[local.name,'local',false],[cloud.name,'cloud',false],[embed.name,'local',true],[unknown.name,'unknown',false]]);
});
test('cloud cannot receive passages without explicit consent; unknown models blocked',async()=>{
 const n=traffic.filter(t=>t.url==='/api/chat').length;
 assert.equal((await post('/api/ollama/chat',{...payload,model:cloud.name})).status,403);
 assert.equal((await post('/api/ollama/chat',{...payload,model:unknown.name})).status,400);
 assert.equal(traffic.filter(t=>t.url==='/api/chat').length,n);
});
test('explicit cloud consent forwards only bounded evidence and no tools or arbitrary options',async()=>{
 const r=await post('/api/ollama/chat',{...payload,model:cloud.name,cloudConsent:true,tools:[{name:'unsafe'}],options:{num_ctx:1000000}});
 assert.equal(r.status,200);const event=traffic.findLast(t=>t.url==='/api/chat').data;
 assert.equal(event.model,cloud.name);assert.equal(event.stream,false);assert.equal(event.tools,undefined);assert.equal(event.options.num_ctx,8192);
 assert.equal(JSON.parse(event.messages[1].content).sources[0].text,payload.hits[0].text);
});
test('local chat accepts evidence, rejects no evidence and malformed citations',async()=>{
 assert.equal((await post('/api/ollama/chat',payload)).status,200);
 assert.equal((await post('/api/ollama/chat',{...payload,hits:[]})).status,400);
 assert.equal((await post('/api/ollama/chat',{...payload,hits:[{...payload.hits[0],citation:2}]})).status,400);
 assert.equal((await post('/api/ollama/chat',{...payload,question:'x'.repeat(1801)})).status,400);
});
test('embeddings are local-only, digest validated and use same model',async()=>{
 const p={model:embed.name,digest:embed.digest,input:['one','two']};
 const r=await post('/api/ollama/embed',p);assert.equal(r.status,200);assert.deepEqual((await r.json()).embeddings,[[1,0],[1,0]]);
 assert.equal((await post('/api/ollama/embed',{...p,model:cloud.name})).status,400);
 assert.equal((await post('/api/ollama/embed',{...p,digest:'wrong'})).status,409);
 assert.equal((await post('/api/ollama/embed',{...p,input:Array(17).fill('a')})).status,400);
});
test('oversized body, wrong content type and unsupported file route rejected',async()=>{
 assert.equal((await post('/api/ollama/chat',{...payload,question:'x'.repeat(140000)})).status,413);
 assert.equal((await fetch(base+'/api/ollama/chat',{method:'POST',headers:{'x-rag-request':'1','content-type':'text/plain'},body:'bad'})).status,415);
});

test('cross-site top-level navigation can load the public UI, but API calls remain blocked',async()=>{
 assert.equal((await fetch(base+'/',{headers:{'sec-fetch-site':'cross-site','sec-fetch-mode':'navigate','sec-fetch-dest':'document'}})).status,200);
 assert.equal((await fetch(base+'/api/ollama/tags',{headers:{'sec-fetch-site':'cross-site'}})).status,403);
});

test('OCR endpoint enforces method, origin, request header, content type and PNG dimensions',async()=>{
 const png=Buffer.alloc(33);Buffer.from([137,80,78,71,13,10,26,10]).copy(png);png.writeUInt32BE(13,8);png.write('IHDR',12);png.writeUInt32BE(100,16);png.writeUInt32BE(100,20);
 let calls=0;const isolated=createRagServer({ocr:async bytes=>{calls++;assert.deepEqual(bytes,png);return {text:'Recognized text',confidence:.92,engine:'Mock OCR'};}}),url=await listen(isolated);
 try{
 const send=(data=png,headers={})=>fetch(url+'/api/ocr',{method:'POST',headers:{'content-type':'image/png','x-rag-request':'1',...headers},body:data});
 assert.equal((await fetch(url+'/api/ocr')).status,405);
 assert.equal((await send(png,{origin:'https://untrusted.invalid'})).status,403);
 assert.equal((await send(png,{'x-rag-request':''})).status,403);
 assert.equal((await send(png,{'content-type':'text/plain'})).status,415);
 assert.equal((await send(Buffer.from('not png'))).status,400);
 const huge=Buffer.from(png);huge.writeUInt32BE(10000,16);
 assert.equal((await send(huge)).status,413);
 assert.equal(calls,0);
 const r=await send();assert.equal(r.status,200);assert.deepEqual(await r.json(),{text:'Recognized text',confidence:.92,engine:'Mock OCR'});assert.equal(calls,1);
 assert.equal((await fetch(url+'/ocr-vision.m')).status,404);
 }finally{await close(isolated);}
});
