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
export async function extractFile(file) {
  if(file.size>LIMITS.fileBytes)throw Error('File exceeds 25 MB limit');
  const ext=file.name.split('.').pop().toLowerCase();
  let pages=[];
  if(ext==='pdf'){
    pdfPromise??=import('/vendor/pdf.mjs').catch(e=>{pdfPromise=null;throw e;});
    const pdfjs=await pdfPromise;
    pdfjs.GlobalWorkerOptions.workerSrc='/vendor/pdf.worker.mjs';
    const loading=pdfjs.getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,
      cMapUrl:'/vendor/cmaps/',cMapPacked:true,standardFontDataUrl:'/vendor/standard_fonts/',wasmUrl:'/vendor/wasm/',iccUrl:'/vendor/iccs/',
      disableFontFace:true});
    loading.onPassword=()=>{loading.destroy().catch(()=>{});};
    try {
      const pdf=await loading.promise;
      if(pdf.numPages>LIMITS.pageLimit)throw Error('PDF exceeds 250 pages; split it first');
      let chars=0;
      for(let page=1;page<=pdf.numPages;page++){
        const p=await pdf.getPage(page),content=await p.getTextContent();
        const text=content.items.map(x=>x.str||'').join(' ');
        if((chars+=text.length)>LIMITS.textChars)throw Error('Extracted text too large');
        pages.push({page,text});p.cleanup();
      }
    }finally{await loading.destroy().catch(()=>{});}
    if(!pages.some(p=>p.text.trim()))throw Error('No extractable PDF text. Scans require OCR before uploading.');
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
  } else throw Error('Unsupported file type (try PDF, DOCX, TXT, Markdown, CSV or code)');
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
