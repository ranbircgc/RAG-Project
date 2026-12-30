import {LIMITS} from '/engine.mjs';
const textual=new Set(['txt','md','markdown','csv','tsv','json','jsonl','log','html','htm','xml','yaml','yml','rst','py','js','mjs','ts','css','sql','java','cpp','c','h','hpp','go','rs','sh']);
let pdfPromise,mammothPromise;
// Bounded central-directory preflight before handing an Office ZIP to a decompressor.
// Refuse unsupported ZIP64/encrypted archives; this is not a complete archive sandbox.
export function checkDocxArchive(buffer) {
  const view=new DataView(buffer);let eocd=-1;
  for(let i=view.byteLength-22;i>=Math.max(0,view.byteLength-65557);i--) {
    if(view.getUint32(i,true)===0x06054b50&&i+22+view.getUint16(i+20,true)===view.byteLength){eocd=i;break;}
  }
  if(eocd<0)throw Error('Invalid DOCX archive');
  const count=view.getUint16(eocd+10,true),size=view.getUint32(eocd+12,true),start=view.getUint32(eocd+16,true);
  if(view.getUint16(eocd+4,true)||view.getUint16(eocd+6,true)||count>1000||start+size>eocd)throw Error('Unsupported or oversized DOCX archive');
  let offset=start,total=0;
  for(let i=0;i<count;i++){
    if(offset+46>start+size||view.getUint32(offset,true)!==0x02014b50)throw Error('Invalid DOCX archive directory');
    const flags=view.getUint16(offset+8,true),bytes=view.getUint32(offset+24,true);
    if((flags&1)||(total+=bytes)>60*1024*1024)throw Error('Encrypted or oversized DOCX archive');
    offset+=46+view.getUint16(offset+28,true)+view.getUint16(offset+30,true)+view.getUint16(offset+32,true);
  }
  if(offset!==start+size)throw Error('Invalid DOCX archive directory');
}
const imageExt=new Set(['png','jpg','jpeg','webp','bmp']);
const maxPixels=8_000_000;
function boundedScale(width,height,preferred=1){
  return Math.min(preferred,Math.sqrt(maxPixels/(width*height)),6000/width,6000/height);
}
function canvasFor(width,height,scale=1){
  const c=document.createElement('canvas');c.width=Math.max(1,Math.floor(width*scale));c.height=Math.max(1,Math.floor(height*scale));
  return c;
}
async function ocrCanvas(canvas,signal){
  signal?.throwIfAborted();
  const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
  if(!blob)throw Error('Could not prepare image for OCR');
  const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),125_000);
  const abort=()=>ctl.abort(signal.reason);signal?.addEventListener('abort',abort,{once:true});
  try{
    signal?.throwIfAborted();
    const response=await fetch('/api/ocr',{method:'POST',headers:{'Content-Type':'image/png','X-RAG-Request':'1'},body:blob,signal:ctl.signal,cache:'no-store'});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw Error(result.error||'Local OCR failed');
    if(typeof result.text!=='string')throw Error('Invalid OCR response');
    return {text:result.text,ocr:true,confidence:result.confidence??null,engine:result.engine};
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);canvas.width=canvas.height=1;}
}
function mergeText(native,recognized){
  if(!native.trim())return recognized;
  const norm=x=>x.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim();
  const base=norm(native);
  const extra=recognized.split(/\r?\n/).filter(line=>norm(line)&&!base.includes(norm(line)));
  return extra.length?native+'\n'+extra.join('\n'):native;
}
export async function extractFile(file,{ocrAll=false,signal,onProgress=()=>{}}={}) {
  signal?.throwIfAborted();
  if(file.size>LIMITS.fileBytes)throw Error('File exceeds 25 MB limit');
  const ext=file.name.split('.').pop().toLowerCase();
  let pages=[];
  if(ext==='pdf'){
    pdfPromise??=import('/vendor/pdf.mjs').catch(e=>{pdfPromise=null;throw e;});
    const pdfjs=await pdfPromise;signal?.throwIfAborted();
    pdfjs.GlobalWorkerOptions.workerSrc='/vendor/pdf.worker.mjs';
    const loading=pdfjs.getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,
      cMapUrl:'/vendor/cmaps/',cMapPacked:true,standardFontDataUrl:'/vendor/standard_fonts/',wasmUrl:'/vendor/wasm/',iccUrl:'/vendor/iccs/',
      disableFontFace:true});
    let destroying;const destroy=()=>destroying??=loading.destroy().catch(()=>{});
    loading.onPassword=()=>{destroy();};
    const abort=()=>{destroy();};signal?.addEventListener('abort',abort,{once:true});
    try {
      signal?.throwIfAborted();
      const pdf=await loading.promise;signal?.throwIfAborted();
      if(pdf.numPages>LIMITS.pageLimit)throw Error('PDF exceeds 250 pages; split it first');
      let chars=0;
      for(let page=1;page<=pdf.numPages;page++){
        signal?.throwIfAborted();
        const p=await pdf.getPage(page),content=await p.getTextContent();signal?.throwIfAborted();
        const text=content.items.map(x=>x.str||'').join(' ');
        let extracted={page,text};
        if(ocrAll||!text.trim()){
          onProgress('OCR page '+page+' / '+pdf.numPages+'…');
          const base=p.getViewport({scale:1});
          const scale=boundedScale(base.width,base.height,2.5);
          const viewport=p.getViewport({scale});
          const canvas=canvasFor(viewport.width,viewport.height);
          try{
            await p.render({canvas,canvasContext:canvas.getContext('2d'),viewport}).promise;
            const result=await ocrCanvas(canvas,signal);
            extracted={page,...result,text:mergeText(text,result.text),ocrWarning:!result.text.trim()?'No text recognized':Number.isFinite(result.confidence)&&result.confidence<.65?'Low OCR confidence; verify against original':null};
          }catch(e){
            signal?.throwIfAborted();
            extracted={page,text,ocrWarning:'OCR unavailable for page '+page+': '+e.message};
          }finally{canvas.width=canvas.height=1;}
        }
        if((chars+=extracted.text.length)>LIMITS.textChars)throw Error('Extracted text too large');
        pages.push(extracted);p.cleanup();
      }
    }finally{signal?.removeEventListener('abort',abort);await destroy();}
    if(!pages.some(p=>p.text.trim()))throw Error(pages.find(p=>p.ocrWarning?.startsWith('OCR unavailable'))?.ocrWarning||'No readable text found by OCR; try a clearer scan.');
  } else if(imageExt.has(ext)){
    onProgress('Recognizing image text locally…');
    let bitmap;
    try{
      bitmap=await createImageBitmap(file);signal?.throwIfAborted();
      const canvas=canvasFor(bitmap.width,bitmap.height,boundedScale(bitmap.width,bitmap.height));
      const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
      const result=await ocrCanvas(canvas,signal);pages=[{page:null,image:true,...result,ocrWarning:Number.isFinite(result.confidence)&&result.confidence<.65?'Low OCR confidence; verify against original':null}];
    }finally{bitmap?.close();}
  } else if(ext==='docx'){
    mammothPromise??=new Promise((resolve,reject)=>{const s=document.createElement('script');s.src='/vendor/mammoth.js';s.onload=()=>window.mammoth?resolve(window.mammoth):reject(Error('DOCX reader unavailable'));s.onerror=()=>reject(Error('DOCX reader unavailable'));document.head.append(s);}).catch(e=>{mammothPromise=null;throw e;});
    const m=await mammothPromise;
    const arrayBuffer=await file.arrayBuffer();checkDocxArchive(arrayBuffer);
    const result=await m.extractRawText({arrayBuffer});pages=[{page:null,text:result.value}];
  } else if(textual.has(ext)||(!file.name.includes('.')&&file.type.startsWith('text/'))){
    let text=await file.text();
    // Parse HTML as inert text rather than creating executable DOM or fetching embedded assets.
    if(ext==='html'||ext==='htm')text=text.replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ').replace(/<!--[^]*?-->/g,' ').replace(/<[^>]*>/g,' ');
    if(text.includes('\u0000'))throw Error('Binary content cannot be indexed as text');
    pages=[{page:null,text}];
  } else throw Error('Unsupported file type (try PDF, PNG, JPEG, WebP, BMP, DOCX, TXT, Markdown, CSV or code)');
  signal?.throwIfAborted();
  if(!pages.some(p=>p.text.trim()))throw Error('No readable text found');
  if(pages.reduce((s,p)=>s+p.text.length,0)>LIMITS.textChars)throw Error('Extracted text too large; split the file');
  return pages;
}
export async function filesFromDrop(items, fallback) {
  const output=[];
  const visit=(entry,path='')=>new Promise((resolve)=>{
    if(!entry||output.length>=LIMITS.files){resolve();return;}
    if(entry.isFile)entry.file(file=>{if(output.length<LIMITS.files)output.push({file,name:path+file.name});resolve();},resolve);
    else if(entry.isDirectory){
      const reader=entry.createReader();
      const read=()=>reader.readEntries(async entries=>{
        if(!entries.length||output.length>=LIMITS.files){resolve();return;}
        for(const child of entries)await visit(child,path+entry.name+'/');
        read();
      },resolve);
      read();
    }else resolve();
  });
  // Grab entries synchronously before the browser drops access to the DataTransfer.
  const entries=[...items].map(i=>i.webkitGetAsEntry?.()).filter(Boolean);
  for(const e of entries)await visit(e);
  return output.length?output:[...fallback].map(file=>({file,name:file.webkitRelativePath||file.name}));
}
