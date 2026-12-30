import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
export const OCR_MAX_BYTES=24*1024*1024, OCR_MAX_PIXELS=8_000_000;
export function validatePng(buffer){
  if(!Buffer.isBuffer(buffer)||buffer.length<33||buffer.length>OCR_MAX_BYTES||
    !buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||
    buffer.readUInt32BE(8)!==13||buffer.toString('ascii',12,16)!=='IHDR')throw Object.assign(Error('Expected a valid PNG image'),{status:400});
  const width=buffer.readUInt32BE(16),height=buffer.readUInt32BE(20);
  if(!width||!height||width>6000||height>6000||width*height>OCR_MAX_PIXELS)throw Object.assign(Error('Image exceeds OCR pixel limit'),{status:413});
}
function run(cmd,args,input,signal){
  return new Promise((resolve,reject)=>{
    if(signal?.aborted){reject(Error('OCR stopped'));return;}
    const child=spawn(cmd,args,{stdio:['pipe','pipe','ignore'],windowsHide:true});
    let chunks=[],size=0,done=false;
    const finish=(error,result)=>{if(done)return;done=true;clearTimeout(timeout);signal?.removeEventListener('abort',abort);error?reject(error):resolve(result);};
    const abort=()=>{child.kill('SIGKILL');finish(Error('OCR stopped or timed out'));};
    const timeout=setTimeout(abort,90_000);
    signal?.addEventListener('abort',abort,{once:true});
    child.on('error',e=>finish(e));
    child.stdout.on('data',c=>{size+=c.length;if(size>2_000_000){child.kill('SIGKILL');finish(Error('OCR result too large'));}else chunks.push(c);});
    child.on('close',code=>code===0?finish(null,Buffer.concat(chunks).toString('utf8')):finish(Error('OCR process failed')));
    child.stdin.on('error',()=>{});child.stdin.end(input);
  });
}
let nativeHelper;
function compileVision(signal){
  if(!nativeHelper)nativeHelper=(async()=>{
    const folder=mkdtempSync(join(tmpdir(),'rag-ocr-')),binary=join(folder,'vision-ocr');
    try{
      await run('/usr/bin/clang',['-fobjc-arc','-O2','-framework','Foundation','-framework','Vision','-framework','ImageIO','-framework','CoreGraphics',fileURLToPath(new URL('./ocr-vision.m',import.meta.url)),'-o',binary],Buffer.alloc(0),signal);
      process.once('exit',()=>{try{rmSync(folder,{recursive:true,force:true});}catch{}});
      return binary;
    }catch(e){rmSync(folder,{recursive:true,force:true});throw e;}
  })().catch(e=>{nativeHelper=null;throw e;});
  return nativeHelper;
}
export async function recognizeImage(buffer,signal){
  validatePng(buffer);
  if(process.platform==='darwin'&&existsSync('/usr/bin/clang')){
    try{
      const result=JSON.parse(await run(await compileVision(signal),[],buffer,signal));
      if(typeof result.text!=='string'||!(result.confidence==null||Number.isFinite(result.confidence)&&result.confidence>=0&&result.confidence<=1))throw Error('Invalid Vision output');
      return {text:result.text,confidence:result.confidence??null,engine:'Apple Vision'};
    }catch(e){if(signal?.aborted)throw e;}
  }
  const path=process.platform==='darwin'&&existsSync('/opt/homebrew/bin/tesseract')?'/opt/homebrew/bin/tesseract':'tesseract';
  try{
    const tsv=await run(path,['stdin','stdout','-l','eng','--psm','3','tsv'],buffer,signal);
    const lines=new Map();let total=0,count=0;
    for(const row of tsv.split('\n').slice(1)){
      const cells=row.split('\t');
      if(cells[0]!=='5'||!cells[11]?.trim())continue;
      const key=cells.slice(1,5).join(':');const conf=Number(cells[10]);
      if(!lines.has(key))lines.set(key,[]);lines.get(key).push(cells.slice(11).join('\t').trim());
      if(Number.isFinite(conf)&&conf>=0&&conf<=100){total+=conf;count++;}
    }
    return {text:[...lines.values()].map(words=>words.join(' ')).join('\n'),confidence:count?total/count/100:null,engine:'Tesseract (English)'};
  }catch(e){
    if(signal?.aborted)throw Object.assign(Error('Local OCR timed out'),{status:504});
    throw Object.assign(Error('Local OCR unavailable. On macOS install Xcode Command Line Tools; on other systems install Tesseract with English language data.'),{status:503});
  }
}
