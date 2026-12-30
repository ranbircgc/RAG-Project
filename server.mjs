import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeRequest, LIMITS } from './engine.mjs';
import { OCR_MAX_BYTES, validatePng, recognizeImage } from './ocr.mjs';

const root=dirname(fileURLToPath(import.meta.url));
const mime={'.html':'text/html; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.wasm':'application/wasm','.bcmap':'application/octet-stream','.pfb':'application/octet-stream','.ttf':'font/ttf','.icc':'application/octet-stream'};
const staticFiles=new Map([
  ['/','index.html'],['/index.html','index.html'],['/styles.css','styles.css'],['/app.js','app.js'],['/engine.mjs','engine.mjs'],['/ingest.mjs','ingest.mjs'],
  ['/vendor/pdf.mjs','node_modules/pdfjs-dist/build/pdf.min.mjs'],['/vendor/pdf.worker.mjs','node_modules/pdfjs-dist/build/pdf.worker.min.mjs'],
  ['/vendor/mammoth.js','node_modules/mammoth/mammoth.browser.min.js']
]);
const infra=(path)=>{
  const m=path.match(/^\/vendor\/(cmaps|standard_fonts|wasm|iccs)\/([A-Za-z0-9_.-]+)$/);
  return m&&m[2]!=='.'&&m[2]!=='..'?'node_modules/pdfjs-dist/'+m[1]+'/'+m[2]:null;
};
const safeHeaders={
  'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-frame-options':'DENY',
  'content-security-policy':"default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self'; worker-src 'self' blob:; font-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'cross-origin-resource-policy':'same-origin','permissions-policy':'camera=(), microphone=(), geolocation=()'
};
const json=(res,status,value)=>{if(res.writableEnded||res.destroyed)return;res.writeHead(status,{...safeHeaders,'content-type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));};
class HttpError extends Error{constructor(status,message){super(message);this.status=status;}}
function body(req,max=128*1024){
  if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))throw new HttpError(415,'Expected application/json');
  if(Number(req.headers['content-length'])>max)throw new HttpError(413,'Request too large');
  return new Promise((resolve,reject)=>{
    const chunks=[];let length=0,over=false;
    req.on('data',c=>{length+=c.length;if(length>max){if(!over)reject(new HttpError(413,'Request too large'));over=true;}else if(!over)chunks.push(c);});
    req.on('end',()=>{if(over)return;try{const x=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!x||Array.isArray(x)||typeof x!=='object')throw Error();resolve(x);}catch{reject(new HttpError(400,'Invalid JSON object'));}});
    req.on('error',reject);
  });
}
const validateModel=(model)=>typeof model==='string'&&model.length<=160&&/^[A-Za-z0-9][A-Za-z0-9_.:\/-]*$/.test(model);
const isCloud=(m)=>Boolean(m.remote_host||m.remote_model||m.remoteHost||m.remoteModel||/(?:^|[-:_.\/])cloud(?:$|[-:_.\/])/i.test(m.name));
function classify(m){
  const name=m.name||m.model;if(!validateModel(name))return null;
  // Unknown or manifest-only models are never treated as local.
  const cloud=isCloud({...m,name});
  const local=!cloud&&Number(m.size)>1_000_000&&typeof m.digest==='string'&&m.digest.length>=32;
  return {name,digest:typeof m.digest==='string'?m.digest:'',size:Number(m.size)||0,location:cloud?'cloud':local?'local':'unknown',embedding:local&&/(embed|bge-|minilm|snowflake-arctic|mxbai)/i.test(name)};
}
function validateChat(payload){
  if(!validateModel(payload.model)||typeof payload.question!=='string'||!payload.question.trim()||payload.question.length>LIMITS.queryChars)throw new HttpError(400,'Invalid model or question');
  if(!Array.isArray(payload.hits)||!payload.hits.length||payload.hits.length>12)throw new HttpError(400,'At least one evidence passage is required');
  let size=0;
  const hits=payload.hits.map((h,i)=>{
    if(!h||h.citation!==i+1||typeof h.name!=='string'||h.name.length>350||typeof h.text!=='string'||!h.text.trim()||h.text.length>2000||!(h.page===null||Number.isInteger(h.page)&&h.page>0&&h.page<=LIMITS.pageLimit))throw new HttpError(400,'Invalid evidence passage');
    size+=h.text.length+h.name.length+80;
    return {citation:i+1,name:h.name,text:h.text,page:h.page};
  });
  if(size>LIMITS.contextChars)throw new HttpError(413,'Evidence exceeds context budget');
  return hits;
}
function validateEmbed(p){
  if(!validateModel(p.model)||!Array.isArray(p.input)||!p.input.length||p.input.length>16||p.input.some(v=>typeof v!=='string'||!v.trim()||v.length>2400))throw new HttpError(400,'Invalid embedding input');
}
export function createRagServer({upstream='http://127.0.0.1:11434',timeoutMs=120_000,ocr=recognizeImage}={}){
  async function upstreamJson(route,{data,signal,max=2*1024*1024}={}){
    let resp;
    try{resp=await fetch(upstream+route,{method:data?'POST':'GET',headers:data?{'content-type':'application/json'}:undefined,body:data?JSON.stringify(data):undefined,redirect:'error',signal});}
    catch{if(signal?.aborted)throw new HttpError(504,'Ollama request timed out or stopped');throw new HttpError(503,'Ollama unavailable. Start it with ollama serve.');}
    if(!resp.ok){await resp.body?.cancel().catch(()=>{});throw new HttpError([400,401,403,404,429,503].includes(resp.status)?resp.status:502,'Ollama request failed ('+resp.status+'). Check the selected model and Ollama.');}
    const parts=[];let size=0;
    try{for await(const c of resp.body){size+=c.length;if(size>max)throw new HttpError(502,'Ollama response too large');parts.push(c);}return JSON.parse(Buffer.concat(parts).toString('utf8'));}
    catch(error){if(error instanceof HttpError)throw error;throw new HttpError(502,'Invalid Ollama response');}
  }
  async function models(signal){
    const result=await upstreamJson('/api/tags',{signal});
    if(!Array.isArray(result.models))throw new HttpError(502,'Invalid model list from Ollama');
    return result.models.slice(0,500).map(classify).filter(Boolean);
  }
  let active=0,ocrActive=false;
  const server=createServer(async(req,res)=>{
    const host=req.headers.host||'', port=server.address()?.port;
    if(![('127.0.0.1:'+port),('localhost:'+port)].includes(host.toLowerCase())){
      json(res,403,{error:'Local same-origin requests only'});return;
    }
    let url;try{url=new URL(req.url,'http://'+host);}catch{json(res,400,{error:'Invalid request URL'});return;}
    if(url.origin!=='http://'+host||url.search){json(res,400,{error:'Unexpected URL'});return;}
    const path=url.pathname;
    if(path.startsWith('/api/')){
      if((req.headers.origin&&req.headers.origin!=='http://'+host)||(req.headers['sec-fetch-site']&&!['same-origin','none'].includes(req.headers['sec-fetch-site']))){json(res,403,{error:'Local same-origin requests only'});return;}
      if(path==='/api/health'&&req.method==='GET'){json(res,200,{status:'ok'});return;}
      if(path==='/api/ocr'){
        if(req.method!=='POST'){json(res,405,{error:'Method not allowed'});return;}
        if(req.headers['x-rag-request']!=='1'){json(res,403,{error:'Missing same-origin request header'});return;}
        if(req.headers['content-type']!=='image/png'){json(res,415,{error:'Expected image/png'});return;}
        if(Number(req.headers['content-length'])>OCR_MAX_BYTES){json(res,413,{error:'Image exceeds OCR size limit'});return;}
        if(ocrActive){json(res,429,{error:'OCR busy. Retry after the current page.'});return;}
        ocrActive=true;const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),120_000);
        res.once('close',()=>ctl.abort());
        try{
          const parts=[];let size=0;
          for await(const chunk of req){size+=chunk.length;if(size>OCR_MAX_BYTES)throw new HttpError(413,'Image exceeds OCR size limit');parts.push(chunk);}
          const bytes=Buffer.concat(parts);validatePng(bytes);
          const result=await ocr(bytes,ctl.signal);
          if(typeof result?.text!=='string'||result.text.length>LIMITS.textChars||typeof result.engine!=='string'||
            !(result.confidence===null||Number.isFinite(result.confidence)&&result.confidence>=0&&result.confidence<=1))throw new HttpError(502,'Invalid OCR output');
          json(res,200,{text:result.text,confidence:result.confidence,engine:result.engine});
        }catch(e){json(res,e.status||500,{error:e.status?e.message:'Local OCR failed; retry with a clearer image'});}
        finally{clearTimeout(timer);ocrActive=false;}
        return;
      }
      if(!['/api/ollama/tags','/api/ollama/chat','/api/ollama/embed'].includes(path)){json(res,404,{error:'Unsupported API route'});return;}
      if(path==='/api/ollama/tags'&&req.method!=='GET'||path!=='/api/ollama/tags'&&req.method!=='POST'){json(res,405,{error:'Method not allowed'});return;}
      if(req.method==='POST'&&req.headers['x-rag-request']!=='1'){json(res,403,{error:'Missing same-origin request header'});return;}
      if(active>=2){json(res,429,{error:'Busy. Wait for the current request to finish.'});return;}
      active++;
      const ctl=new AbortController(), timer=setTimeout(()=>ctl.abort(),timeoutMs);
      res.once('close',()=>ctl.abort());
      try{
        if(path==='/api/ollama/tags'){json(res,200,{models:await models(ctl.signal)});return;}
        const p=await body(req);
        let hits;
        if(path.endsWith('/chat'))hits=validateChat(p);else validateEmbed(p);
        // Refresh models before forwarding, so a stale browser can't bypass local/cloud classification.
        const selected=(await models(ctl.signal)).find(m=>m.name===p.model);
        if(!selected||selected.location==='unknown')throw new HttpError(400,'Model must be installed and identifiable as local or cloud');
        if(path.endsWith('/embed')){
          if(selected.location!=='local'||!selected.embedding)throw new HttpError(400,'Only recognized local embedding models are supported');
          if(p.digest!==selected.digest)throw new HttpError(409,'Embedding model changed. Refresh models and rebuild the index.');
          const result=await upstreamJson('/api/embed',{signal:ctl.signal,data:{model:p.model,input:p.input,truncate:false,keep_alive:'2m'}});
          const e=result.embeddings;
          if(!Array.isArray(e)||e.length!==p.input.length||!e.every(v=>Array.isArray(v)&&v.length>0&&v.length<=8192&&v.length===e[0]?.length&&v.every(Number.isFinite)))throw new HttpError(502,'Invalid embedding vectors');
          json(res,200,{embeddings:e});return;
        }
        if(selected.embedding)throw new HttpError(400,'Select a generation model, not an embedding model');
        if(selected.location==='cloud'&&p.cloudConsent!==true)throw new HttpError(403,'Explicit consent required before sending retrieved text to Ollama Cloud');
        const prompt=makeRequest(p.question,hits,p.overview===true);
        const data={model:p.model,...prompt,stream:false,think:false,options:{temperature:.1,num_predict:1000,num_ctx:8192},keep_alive:'2m'};
        const result=await upstreamJson('/api/chat',{data,signal:ctl.signal});
        if(typeof result.message?.content!=='string'||result.message.content.length>64000)throw new HttpError(502,'Invalid generation response');
        json(res,200,{content:result.message.content});return;
      }catch(err){json(res,err.status||500,{error:err.status?err.message:'Request could not be processed'});}
      finally{active--;clearTimeout(timer);}
      return;
    }
    if(!['GET','HEAD'].includes(req.method)){json(res,405,{error:'Method not allowed'});return;}
    const file=staticFiles.get(path)||infra(path);
    if(!file){json(res,404,{error:'Not found'});return;}
    try{
      const data=await readFile(join(root,file));
      res.writeHead(200,{...safeHeaders,'content-type':mime[extname(file)]||'application/octet-stream'});
      res.end(req.method==='HEAD'?undefined:data);
    }catch{json(res,404,{error:'File not found; run npm ci before starting'});}
  });
  server.requestTimeout=130_000;server.headersTimeout=15_000;
  return server;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const port=Number(process.env.RAG_PORT||3000);
  if(!Number.isInteger(port)||port<1024||port>65535)throw Error('RAG_PORT must be 1024–65535');
  const server=createRagServer();
  server.listen(port,'127.0.0.1',()=>console.log('RAG Studio: http://127.0.0.1:'+port));
}
