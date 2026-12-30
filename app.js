import {LIMITS,makeChunks,wordCount,retrieve,validateAnswer,isOverview} from './engine.mjs';
import {extractFile,filesFromDrop} from './ingest.mjs';
const $=s=>document.querySelector(s);
const el=(tag,cls,text)=>{const x=document.createElement(tag);if(cls)x.className=cls;if(text!==undefined)x.textContent=text;return x;};
const state={docs:[],chunks:[],models:[],generation:'',embedding:'',embedKey:'',vectors:new Map(),online:false,operation:null,ingesting:false,ingestController:null,detecting:false,trace:null,history:[],previous:null,sequence:0};
const dialogs=new Map([...document.querySelectorAll('dialog')].map(x=>[x.id,x]));
const open=id=>{const d=dialogs.get(id);if(!d.open)d.showModal();};
for(const b of document.querySelectorAll('[data-close]'))b.onclick=()=>dialogs.get(b.dataset.close).close();
const selected=()=>state.docs.filter(d=>d.selected);
const model=name=>state.models.find(m=>m.name===name);
const generation=()=>model(state.generation);
const activeChunks=()=>{const ids=new Set(selected().map(d=>d.id));return state.chunks.filter(c=>ids.has(c.docId));};
function notify(message){$('#session-message').textContent=message;}
function scroll(){requestAnimationFrame(()=>{$('#chat-area').scrollTop=$('#chat-area').scrollHeight;});}
function labelModel(){const m=generation();return m?m.name+(m.location==='cloud'?' · cloud':' · local'):'Extractive search';}
function renderPrivacy(){
  const m=generation(),cloud=m?.location==='cloud';
  $('#model-button').textContent=labelModel();
  $('#sidebar-mode').textContent=cloud?'Cloud selected · opt-in':m?'Local Ollama':'Local retrieval';
  $('#sidebar-status').textContent=state.online?'Ollama connected':'Works without Ollama';
  $('#status-dot').classList.toggle('cloud',cloud);
  $('#privacy-note').textContent=cloud?'Cloud selected · permission required per question':'Local processing · Session-only library';
}
function renderSources(){
  const docs=state.docs,sel=selected().length,count=state.chunks.length;
  $('#doc-count').textContent=docs.length;$('#mobile-count').textContent=docs.length;
  $('#source-summary').textContent=docs.length?sel+' of '+docs.length+' sources · '+count+' passages':'No sources yet';
  $('#source-button').textContent=docs.length&&sel!==docs.length?sel+' source'+(sel===1?'':'s')+' selected':'All sources';
  $('#hero-status').textContent=docs.length?sel+' selected · '+count+' indexed passages':'No sources indexed yet';
  const list=$('#source-list');list.replaceChildren();
  if(!docs.length)list.append(el('p','empty','Upload files or a folder to begin.'));
  for(const d of docs){
    const box=el('div','source'),badge=el('span','file-badge',d.name.split('.').pop().slice(0,5).toUpperCase()),label=el('label'),check=el('input');
    check.type='checkbox';check.dataset.docId=d.id;check.checked=d.selected;check.disabled=!!state.operation||state.ingesting;check.setAttribute('aria-label','Include '+d.name);
    check.onchange=()=>{const wasFocused=document.activeElement===check;d.selected=check.checked;renderSources();if(wasFocused)list.querySelector('input[data-doc-id='+d.id+']')?.focus();};
    const content=el('div');content.append(el('b','',d.name),el('small','',d.words.toLocaleString()+' words · '+d.count+' passages'+(d.pages?(' · '+d.pages+' pages'):'')+(d.ocrPages?' · OCR '+d.ocrPages+(d.ocrConfidence!==null?' ('+Math.round(d.ocrConfidence*100)+'% confidence)':''):'')+(d.ocrWarnings?' · '+d.ocrWarnings+' OCR warnings':'')));
    label.append(check,content);
    const remove=el('button','remove-doc','×');remove.type='button';remove.disabled=check.disabled;remove.setAttribute('aria-label','Remove '+d.name);
    remove.onclick=()=>{const ids=new Set(state.chunks.filter(c=>c.docId===d.id).map(c=>c.id));state.docs=state.docs.filter(x=>x!==d);state.chunks=state.chunks.filter(c=>c.docId!==d.id);for(const id of ids)state.vectors.delete(id);renderSources();notify('Source removed from library.');};
    box.append(badge,label,remove);list.append(box);
  }
  const locked=!!state.operation||state.ingesting;
  $('#clear-sources').disabled=locked||!docs.length;$('#select-all').disabled=locked||!docs.length;
}
function setLocked(){
  const busy=!!state.operation,locked=busy||state.ingesting;
  for(const id of ['file-input','folder-input','ocr-all','generation-model','embedding-model','top-k','linked-evidence'])$('#'+id).disabled=locked;
  $('#refresh-models').disabled=locked||state.detecting;
  $('#cancel-ingest').hidden=!state.ingesting;$('#cancel-ingest').disabled=!!state.ingestController?.signal.aborted;
  $('#send').disabled=locked||state.detecting;$('#send').hidden=busy;$('#stop').hidden=!busy;
  $('#new-chat').disabled=state.ingesting;$('#mobile-new').disabled=state.ingesting;
  $('#followup').disabled=busy||!state.previous;$('#export-chat').disabled=busy||!state.history.length;
  document.querySelectorAll('.suggestion').forEach(b=>b.disabled=locked||state.detecting);
  renderSources();
}
async function call(path,body,signal){
  const response=await fetch('/api/ollama/'+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json','X-RAG-Request':'1'}:undefined,body:body?JSON.stringify(body):undefined,signal,cache:'no-store'});
  const p=await response.json().catch(()=>({}));
  if(!response.ok)throw Error(p.error||'Local service returned '+response.status);
  return p;
}
function option(label,value){const o=el('option','',label);o.value=value;return o;}
function populateModels(){
  const g=$('#generation-model'),e=$('#embedding-model');
  g.replaceChildren(option('Extractive only (no Ollama needed)',''));
  e.replaceChildren(option('Keyword search (BM25)',''));
  for(const m of state.models){
    if(m.location==='unknown')continue;
    if(m.embedding){if(m.location==='local')e.append(option(m.name+' · local',m.name));}
    else g.append(option(m.name+' · '+m.location,m.name));
  }
  g.value=state.generation;e.value=state.embedding;
  if(g.value!==state.generation)state.generation='';
  if(e.value!==state.embedding){state.embedding='';state.vectors.clear();state.embedKey='';}
  renderPrivacy();
}
async function detectModels(initial=false){
  if(state.detecting||state.operation||state.ingesting)return;
  state.detecting=true;setLocked();
  const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),7000);
  try{
    const payload=await call('tags',null,ctl.signal);state.online=true;state.models=payload.models||[];
    if(initial){
      const local=state.models.filter(m=>m.location==='local'&&!m.embedding);
      state.generation=(local.find(m=>m.name==='qwen3:8b')||local[0])?.name||'';
    }
    $('#ollama-status').textContent=state.models.length?'Connected to local Ollama. Select a model below.':'Ollama is running, but no installed models were found.';
    if(state.models.some(m=>m.location==='unknown'))$('#ollama-status').textContent+=' Unverified model locations were excluded.';
  }catch{state.online=false;state.models=[];$('#ollama-status').textContent='Ollama offline. Start with ollama serve, then refresh. Extractive search still works.';}
  finally{clearTimeout(timer);state.detecting=false;populateModels();setLocked();}
}
$('#generation-model').onchange=e=>{state.generation=e.target.value;renderPrivacy();};
$('#embedding-model').onchange=e=>{state.embedding=e.target.value;state.embedKey='';state.vectors.clear();$('#embed-status').textContent=state.embedding?'Selected model will index selected documents locally on the next question.':'Keyword search works without any AI model. Optional: ollama pull nomic-embed-text.';};
$('#cancel-ingest').onclick=()=>{state.ingestController?.abort();$('#cancel-ingest').disabled=true;$('#ingest-status').textContent='Stopping import…';};
async function addFiles(input){
  if(state.ingesting||state.operation)return;
  state.ingesting=true;const ctl=new AbortController();state.ingestController=ctl;setLocked();
  const failures=$('#ingest-errors');failures.replaceChildren();let added=0,skipped=0;
  try{
    for(const item of input){
      if(ctl.signal.aborted)break;
      const file=item.file||item,name=String(item.name||file.webkitRelativePath||file.name).slice(0,350);
      $('#ingest-status').textContent='Reading '+name+'…';
      try{
        if(state.docs.length>=LIMITS.files)throw Error('Library file limit reached');
        if(file.size>LIMITS.fileBytes)throw Error('File exceeds 25 MB limit');
        const bytes=await file.arrayBuffer();ctl.signal.throwIfAborted();
        const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(b=>b.toString(16).padStart(2,'0')).join('');
        ctl.signal.throwIfAborted();
        if(state.docs.some(d=>d.hash===hash)){skipped++;continue;}
        const pages=await extractFile(file,{ocrAll:$('#ocr-all').checked,signal:ctl.signal,onProgress:progress=>{if(!ctl.signal.aborted)$('#ingest-status').textContent=name+': '+progress;}});
        ctl.signal.throwIfAborted();
        const ocrPages=pages.filter(p=>p.ocr),confidences=ocrPages.map(p=>p.confidence).filter(Number.isFinite);
        const id='d'+(++state.sequence),doc={id,name,hash,selected:true,words:pages.reduce((a,p)=>a+wordCount(p.text),0),pages:pages[0]?.page?pages.length:0,ocrPages:ocrPages.length,ocrConfidence:confidences.length?confidences.reduce((a,b)=>a+b,0)/confidences.length:null,ocrWarnings:pages.filter(p=>p.ocrWarning).length};
        const chunks=makeChunks(pages,doc);
        if(!chunks.length)throw Error('No passages to index');
        if(state.chunks.length+chunks.length>LIMITS.chunks)throw Error('Library passage limit reached; use a smaller file or remove a source');
        doc.count=chunks.length;for(const p of pages.filter(x=>x.ocrWarning))failures.append(el('li','',name+(p.page?' page '+p.page:'')+': '+p.ocrWarning));state.docs.push(doc);state.chunks.push(...chunks);added++;
        renderSources();
      }catch(e){if(ctl.signal.aborted)break;failures.append(el('li','',name+': '+(e.message||'Could not read file')));}
      if(failures.childElementCount>=60){failures.append(el('li','','Stopped after 60 file errors.'));break;}
    }
  }finally{
    state.ingesting=false;state.ingestController=null;$('#ingest-status').textContent=(ctl.signal.aborted?'Import stopped. ':'')+added+' added'+(skipped?', '+skipped+' identical files skipped':'')+'.';
    if(failures.childElementCount)$('#ingest-status').textContent+=' Some files or pages had warnings; see details.';
    $('#file-input').value='';$('#folder-input').value='';setLocked();
  }
}
async function hybrid(chunks,question,ctl){
  const m=model(state.embedding);
  if(!m||m.location!=='local'||!m.embedding)return null;
  if(chunks.length>LIMITS.embedChunks)throw Error('Too many selected passages for local semantic indexing (max 500)');
  const key=m.name+':'+m.digest;if(state.embedKey!==key){state.vectors.clear();state.embedKey=key;}
  const missing=chunks.filter(c=>!state.vectors.has(c.id));
  for(let i=0;i<missing.length;i+=8){
    if(ctl.signal.aborted)throw new DOMException('Stopped','AbortError');
    const batch=missing.slice(i,i+8);
    notify('Indexing semantic passages '+Math.min(i+batch.length,missing.length)+' / '+missing.length+'…');
    $('#embed-status').textContent='Building local index ('+Math.min(i+batch.length,missing.length)+' / '+missing.length+')';
    const p=await call('embed',{model:m.name,digest:m.digest,input:batch.map(c=>c.text)},ctl.signal);
    batch.forEach((c,j)=>state.vectors.set(c.id,p.embeddings[j]));
  }
  notify('Matching semantic evidence…');
  const p=await call('embed',{model:m.name,digest:m.digest,input:[question]},ctl.signal);
  $('#embed-status').textContent=state.vectors.size+' passages indexed in memory with '+m.name+'.';
  return {embeddings:state.vectors,queryVector:p.embeddings[0]};
}
function inspect(hit,quote){
  $('#citation-heading').textContent='['+hit.citation+'] '+hit.name;
  $('#citation-location').textContent=(hit.page?'PDF page '+hit.page+' · ':'')+'Passage '+hit.number+(hit.ocr?' · OCR '+hit.engine+(Number.isFinite(hit.confidence)?' '+Math.round(hit.confidence*100)+'% confidence':'')+' · Verify against original':'');
  const q=$('#citation-quote');q.hidden=!quote;q.textContent=quote?'Matched model quote: “'+quote+'”':'';
  $('#citation-text').textContent=hit.text;
  const existing=[...dialogs.values()].find(d=>d.open&&d.id!=='citation-panel');if(existing)existing.close();open('citation-panel');
}
function renderTrace(trace){
  const container=$('#diagnostics');container.replaceChildren();
  if(!trace){container.append(el('p','empty','Ask a question to inspect retrieval results.'));return;}
  const dl=el('dl');
  for(const [k,v] of Object.entries({'Retrieval method':trace.mode,'Selected sources':trace.sources,'Indexed passages searched':trace.searched,'Candidates':trace.candidates,'Evidence used':trace.hits.length,'Retrieval latency':trace.retrievalMs+' ms','Generation':trace.generation||'Not requested','Answer status':trace.status||'Pending'})){
    dl.append(el('dt','',k),el('dd','',String(v)));
  }
  container.append(dl);
  if(trace.warning)container.append(el('p','status',trace.warning));
  for(const h of trace.hits){
    const card=el('div','diagnostic-card');
    card.append(el('strong','', '['+h.citation+'] '+h.name+(h.page?' · page '+h.page:'')));
    let scores=[];if(h.bm25!==undefined)scores.push('BM25 '+h.bm25.toFixed(3));if(h.cosine!==undefined)scores.push('cosine '+h.cosine.toFixed(3));if(h.rrf!==undefined)scores.push('RRF '+h.rrf.toFixed(4));
    if(h.sample)scores.push('Overview sample');if(h.linkedFromName)scores.push('Linked from '+h.linkedFromName+' through '+h.linkedTerms.join(', ')+' (shared terms, not factual relation)');
    card.append(el('p','',scores.join(' · ')+(h.matched?.length?' · Terms: '+h.matched.join(', '):'')));
    card.append(el('p','',h.text.slice(0,180)+(h.text.length>180?'…':'')));
    const b=el('button','text-button','Inspect passage');b.onclick=()=>inspect(h);card.append(b);container.append(card);
  }
}
function presentTrace(trace){renderTrace(trace);open('analytics-panel');}
function newMessage(question){
  $('#hero').hidden=true;$('#messages').append(el('div','user-message',question));
  const template=$('#message-template').content.cloneNode(true);$('#messages').append(template);
  const card=$('#messages').lastElementChild;card.querySelector('.answer').textContent='Searching sources…';
  card.querySelector('.copy-answer').disabled=true;
  card.querySelector('.show-trace').disabled=true;
  scroll();return card;
}
function finishMessage(card,{answer,hits=[],label,trace,quotes=[]}){
  card.querySelector('.answer-label').textContent=label;
  card.querySelector('.answer').textContent=answer;
  const cite=card.querySelector('.citation-row');cite.replaceChildren();
  for(const h of hits){
    const b=el('button','citation');b.type='button';
    const quote=quotes.find(q=>q.id===h.citation)?.quote;
    b.append(el('b','', '['+h.citation+']'),document.createTextNode(h.name+(h.page?' · p. '+h.page:'')+(h.ocr?' · OCR':'')));
    b.onclick=()=>inspect(h,quote);cite.append(b);
  }
  const copy=card.querySelector('.copy-answer');copy.disabled=false;copy.onclick=async()=>{try{await navigator.clipboard.writeText(answer);notify('Answer copied.');}catch{notify('Clipboard unavailable; select and copy the text instead.');}};
  const details=card.querySelector('.show-trace');details.disabled=!trace;details.onclick=()=>presentTrace(trace);
  scroll();
}
function evidenceText(hits,overview){
  if(!hits.length)return 'No relevant evidence found in the selected sources. Try different words, select more sources, or enable local semantic retrieval.';
  return (overview?'Sampled overview (not a complete summary):':'Retrieved evidence (not a generated answer):')+'\n\n'+hits.map(h=>'['+h.citation+'] '+h.text).join('\n\n');
}
async function consent(question,hits,m){
  const d=dialogs.get('cloud-panel');
  $('#cloud-description').textContent=m.name+' will receive your question ('+question.length+' characters) and '+hits.length+' evidence passages.';
  $('#cloud-sources').replaceChildren(...[...new Set(hits.map(h=>h.name))].map(name=>el('li','',name)));
  d.returnValue='cancel';d.showModal();
  return new Promise(resolve=>d.addEventListener('close',()=>resolve(d.returnValue==='allow'),{once:true}));
}
async function send(question){
  question=question.trim();if(!question||state.operation||state.ingesting||state.detecting)return;
  if(question.length>LIMITS.queryChars){notify('Question is over the character limit.');return;}
  const available=activeChunks(),m=generation(),usePrevious=$('#followup').checked&&state.previous;
  const fullQuestion=usePrevious?('Previous question: '+state.previous+'\nFollow-up: '+question).slice(0,LIMITS.queryChars):question;
  const now=performance.now(),ctl=new AbortController();state.operation=ctl;$('#query').value='';setLocked();
  const card=newMessage(question);
  let trace={mode:'Not started',sources:selected().length,searched:available.length,hits:[],candidates:0,retrievalMs:0,status:'Pending'},result;
  try{
    if(!available.length){
      trace.status='No selected sources';result={answer:'Your selected knowledge base is empty. Open Knowledge library and add or select documents first.',label:'NO EVIDENCE',hits:[]};
    }else{
      let semantic=null;
      if(state.embedding&&!isOverview(question)){
        try{semantic=await hybrid(available,fullQuestion,ctl);}
        catch(e){if(ctl.signal.aborted)throw e;trace.warning='Semantic retrieval unavailable; used keyword search. '+e.message;}
      }
      if(ctl.signal.aborted)throw new DOMException('Stopped','AbortError');
      const r=retrieve(available,isOverview(question)?question:fullQuestion,{...semantic,topK:Number($('#top-k').value),expandLinks:$('#linked-evidence').checked});
      Object.assign(trace,r,{retrievalMs:Math.round(performance.now()-now)});
      if(!r.hits.length){trace.status='Abstained: no matching evidence';result={answer:evidenceText([],false),label:'NO EVIDENCE',hits:[]};}
      else if(!m){trace.status='Extractive results';result={answer:evidenceText(r.hits,r.overview),label:r.overview?'SAMPLED OVERVIEW':'EXTRACTIVE EVIDENCE',hits:r.hits};}
      else{
        let allowed=m.location!=='cloud';
        if(!allowed)allowed=await consent(fullQuestion,r.hits,m);
        if(!allowed){trace.status='Cloud request declined; local evidence only';result={answer:evidenceText(r.hits,r.overview),label:'LOCAL EVIDENCE',hits:r.hits};}
        else{
          trace.generation=m.name+' · '+m.location;notify('Generating cited answer…');card.querySelector('.answer').textContent='Generating from '+r.hits.length+' passages…';
          try{
            const p=await call('chat',{model:m.name,question:fullQuestion,hits:r.hits.map(h=>({name:h.name,text:h.text,page:h.page,citation:h.citation})),overview:!!r.overview,cloudConsent:m.location==='cloud'&&allowed},ctl.signal);
            const validated=validateAnswer(p.content,r.hits);
            if(validated.insufficient){
              trace.status='Model abstained: insufficient evidence';result={answer:validated.answer,label:'INSUFFICIENT EVIDENCE',hits:[]};
            }else{
              const cited=r.hits.filter(h=>validated.citations.some(c=>c.id===h.citation));
              trace.status='Source IDs and quotes checked';
              result={answer:(r.overview?'Sampled overview; not exhaustive.\n\n':'')+validated.answer+'\n\nSource quotes were checked. Review the answer against the passages.',label:(m.location==='cloud'?'CLOUD':'LOCAL')+' · QUOTES CHECKED',hits:cited,quotes:validated.citations};
            }
          }catch(e){if(ctl.signal.aborted)throw e;
            trace.status='Generation unavailable or citations invalid; extractive fallback';trace.warning=e.message;
            result={answer:'The model did not return a verifiable cited answer. Showing the original evidence instead.\n\n'+evidenceText(r.hits,r.overview),label:'EXTRACTIVE FALLBACK',hits:r.hits};
          }
        }
      }
    }
  }catch(e){
    trace.status=ctl.signal.aborted?'Stopped by user':'Unable to retrieve evidence';trace.warning=ctl.signal.aborted?'':e.message;
    result={answer:ctl.signal.aborted?'Question stopped. No further requests will be made.':'Could not complete the request: '+e.message,label:ctl.signal.aborted?'STOPPED':'RETRIEVAL ERROR',hits:[]};
  }finally{
    if(state.operation===ctl){
      state.operation=null;state.trace=trace;
      finishMessage(card,{...result,trace});
      state.history.push({question,answer:result.answer,label:result.label,trace,evidence:result.hits,quotes:result.quotes||[]});
      if(!ctl.signal.aborted&&trace.hits.length)state.previous=question;
      setLocked();notify(trace.warning||trace.status);
    }
  }
}
function reset(){
  if(state.operation){state.operation.abort();state.operation=null;}
  state.history=[];state.trace=null;state.previous=null;$('#followup').checked=false;
  $('#messages').replaceChildren();$('#hero').hidden=false;$('#query').value='';setLocked();notify('New conversation. Sources are retained.');$('#query').focus();
}
function exportChat(){
  if(!state.history.length)return;
  const report={app:'RAG Studio',version:2,createdAt:new Date().toISOString(),notice:'Contains question text, answers and source passages. Keep it private.',conversation:state.history};
  const blob=new Blob([JSON.stringify(report,null,2)],{type:'application/json'});
  const url=URL.createObjectURL(blob),a=el('a');a.href=url;a.download='rag-studio-conversation.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);notify('Conversation exported. Contains source text.');
}
$('#query-form').onsubmit=e=>{e.preventDefault();send($('#query').value);};
$('#query').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();send(e.target.value);}};
$('#stop').onclick=()=>{state.operation?.abort();notify('Stopping…');};
for(const b of document.querySelectorAll('.suggestion'))b.onclick=()=>send(b.dataset.query);
for(const id of ['focus-library','hero-upload','source-button','mobile-library'])$('#'+id).onclick=()=>open('library-panel');
for(const id of ['focus-analytics','mobile-diagnostics'])$('#'+id).onclick=()=>presentTrace(state.trace);
$('#focus-chat').onclick=()=>$('#query').focus();
$('#model-button').onclick=()=>open('ollama-panel');
$('#refresh-models').onclick=()=>detectModels(false);
$('#file-input').onchange=e=>addFiles([...e.target.files]);
$('#folder-input').onchange=e=>addFiles([...e.target.files]);
const dropzone=$('#dropzone');for(const type of ['dragenter','dragover'])dropzone.addEventListener(type,e=>{e.preventDefault();dropzone.classList.add('drag');});
for(const type of ['dragleave','drop'])dropzone.addEventListener(type,e=>{e.preventDefault();dropzone.classList.remove('drag');});
dropzone.addEventListener('drop',async e=>{const items=[...e.dataTransfer.items],fallback=[...e.dataTransfer.files];const files=await filesFromDrop(items,fallback);await addFiles(files);});
$('#select-all').onclick=()=>{state.docs.forEach(d=>d.selected=true);renderSources();};
$('#clear-sources').onclick=()=>{state.docs=[];state.chunks=[];state.vectors.clear();$('#ingest-errors').replaceChildren();$('#ingest-status').textContent='Library cleared. Existing chat answers are retained.';renderSources();};
$('#new-chat').onclick=reset;$('#mobile-new').onclick=reset;$('#export-chat').onclick=exportChat;
document.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'&&![...dialogs.values()].some(d=>d.open)){e.preventDefault();$('#query').focus();}});
setLocked();renderPrivacy();detectModels(true);
