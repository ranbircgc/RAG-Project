// Optional real Ollama + Chrome smoke test. Only fictional source text; local model tags required.
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {createRagServer} from '../server.mjs';
import {pdfFixture} from './fixtures.mjs';
const server=createRagServer();let browser;
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+server.address().port;
try{
 const models=(await (await fetch(base+'/api/ollama/tags')).json()).models;
 const llm=models.find(m=>m.name===(process.env.RAG_TEST_CHAT||'qwen3:8b'));
 const embedding=models.find(m=>m.name===(process.env.RAG_TEST_EMBED||'all-minilm:22m'));
 assert.ok(llm?.location==='local'&&!llm.embedding,'Installed local chat model required');
 assert.ok(embedding?.location==='local'&&embedding.embedding,'Installed local embedding model required');
 browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||undefined,args:['--no-sandbox']});
 const page=await browser.newPage();const external=[];page.on('request',r=>{if(!r.url().startsWith(base)&&!r.url().startsWith('blob:')&&!r.url().startsWith('data:'))external.push(r.url());});
 await page.goto(base);await page.waitForFunction(()=>!document.querySelector('#send').disabled);
 await page.locator('#hero-upload').click();
 await page.locator('#file-input').setInputFiles([
  {name:'atlas.pdf',mimeType:'application/pdf',buffer:pdfFixture()},
  {name:'expenses.txt',mimeType:'text/plain',buffer:Buffer.from('Employees can claim travel costs using an expense reimbursement form. Reimbursement requests must include receipts.')},
  {name:'fridge.txt',mimeType:'text/plain',buffer:Buffer.from('The refrigerator runs at a temperature of three degrees.')}
 ]);
 await page.waitForFunction(()=>/3 added/.test(document.querySelector('#ingest-status').textContent));
 await page.locator('#library-panel [data-close]').click();
 await page.locator('#model-button').click();await page.locator('#generation-model').selectOption('');
 await page.locator('#embedding-model').selectOption(embedding.name);
 await page.locator('#ollama-panel [data-close]').click();
 const ask=async question=>{await page.locator('#query').fill(question);await page.locator('#send').click();await page.waitForFunction(()=>!document.querySelector('#send').disabled&&!document.querySelector('#send').hidden,{},{timeout:125000});};
 await ask('compensation for business trip spending');
 assert.match(await page.locator('.citation-row').last().innerText(),/expenses.txt/);
 await page.locator('.show-trace').last().click();
 const trace=await page.locator('#diagnostics').innerText();assert.match(trace,/Hybrid BM25 \+ semantic/);assert.match(trace,/cosine/);
 console.log('REAL LOCAL EMBEDDINGS: semantic-only query found expected expenses.txt evidence.');console.log(trace.split('Query')[0].slice(0,250));
 await page.locator('#analytics-panel [data-close]').click();
 await page.locator('#model-button').click();await page.locator('#generation-model').selectOption(llm.name);await page.locator('#embedding-model').selectOption('');await page.locator('#ollama-panel [data-close]').click();
 await ask('How many cycles does the Atlas battery require?');
 const label=await page.locator('.answer-label').last().innerText(),answer=await page.locator('.answer').last().innerText();
 assert.match(label,/LOCAL · QUOTES CHECKED/);assert.match(answer,/17 cycles/);
 await page.locator('.citation-row').last().locator('button').first().click();
 assert.match(await page.locator('#citation-location').innerText(),/PDF page 2/);
 assert.match(await page.locator('#citation-quote').innerText(),/17 cycles/);
 assert.deepEqual(external,[]);
 console.log('REAL LOCAL GENERATION:',answer);
 console.log('PDF page 2 and exact quote verified; zero external page requests.');
}finally{await browser?.close();await new Promise(r=>server.close(r));}
