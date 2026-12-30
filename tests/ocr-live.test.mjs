// Explicit local OCR smoke test: synthetic printed scan and hand-lettered image, no network/cloud.
import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {createRagServer} from '../server.mjs';
import {scannedPdfFixture} from './fixtures.mjs';

test('live OCR reads printed scan, handwritten-style image and mixed PDF with citations', {timeout:300_000},async()=>{
 const server=createRagServer({upstream:'http://127.0.0.1:1'}),base=await new Promise(r=>server.listen(0,'127.0.0.1',()=>r('http://127.0.0.1:'+server.address().port)));
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||undefined,args:['--no-sandbox']});
 const page=await browser.newPage();const unexpected=[],ocrResponses=[];
 page.on('request',r=>{if(!r.url().startsWith(base)&&!r.url().startsWith('data:')&&!r.url().startsWith('blob:'))unexpected.push(r.url());});
 page.on('response',async r=>{if(r.url()===base+'/api/ocr'&&r.ok())ocrResponses.push(await r.json());});
 try{
 await page.goto(base);await page.waitForFunction(()=>!document.querySelector('#send').disabled);
 const img=await page.evaluate(()=>{
   const c=document.createElement('canvas');c.width=1200;c.height=480;const x=c.getContext('2d');
   const reset=()=>{x.fillStyle='white';x.fillRect(0,0,c.width,c.height);x.fillStyle='black';};
   reset();x.font='bold 54px Arial';x.fillText('Neptune inspection takes 27 hours.',40,130);x.fillText('Reference code KESTREL 81.',40,220);
   const printed={png:c.toDataURL('image/png').split(',')[1],jpeg:c.toDataURL('image/jpeg',.95).split(',')[1]};
   reset();x.font='68px "Bradley Hand", cursive';x.fillText('Meet at 4 in room 12.',55,150);x.fillText('Bring the notebook.',55,245);
   const handwritten={png:c.toDataURL('image/png').split(',')[1],jpeg:c.toDataURL('image/jpeg',.95).split(',')[1]};
   // Individually drawn letter strokes, rather than type, representing "NOTE 42".
   reset();x.strokeStyle='#19365d';x.lineWidth=13;x.lineCap='round';x.lineJoin='round';
   const stroke=(pts,ox,oy)=>{x.beginPath();pts.forEach(([a,b],i)=>i?x.lineTo(a+ox,b+oy):x.moveTo(a+ox,b+oy));x.stroke();};
   const glyphs=[
     [[0,100],[3,1],[75,103],[78,2]],[[42,0],[10,14],[0,50],[7,83],[37,105],[70,95],[83,56],[77,18],[42,0]],
     [[0,2],[83,0]],[[41,0],[39,104]],[[75,0],[0,4],[1,105],[76,101]],[[2,53],[62,50]],
     [[62,0],[0,70],[85,70]],[[61,3],[60,103]],[[0,20],[19,3],[51,3],[72,20],[64,47],[5,101],[77,100]]];
   const positions=[0,105,214,214,315,315,475,475,580];
   glyphs.forEach((g,i)=>stroke(g,95+positions[i],90+(i%3-1)*3));
   const handdrawn=c.toDataURL('image/png').split(',')[1];
   return {printed,handwritten,handdrawn};
 });
 await page.locator('#hero-upload').click();
 const files=[
 {name:'printed.png',mimeType:'image/png',buffer:Buffer.from(img.printed.png,'base64')},
 {name:'handwriting.png',mimeType:'image/png',buffer:Buffer.from(img.handwritten.png,'base64')},
 {name:'handdrawn.png',mimeType:'image/png',buffer:Buffer.from(img.handdrawn,'base64')},
 {name:'scanned.pdf',mimeType:'application/pdf',buffer:scannedPdfFixture(Buffer.from(img.printed.jpeg,'base64'))}
 ];
 await page.locator('#file-input').setInputFiles(files);
 await page.waitForFunction(()=>/added/.test(document.querySelector('#ingest-status').textContent),null,{timeout:250_000});
 console.log('OCR responses:',JSON.stringify(ocrResponses.map(x=>({engine:x.engine,confidence:x.confidence,text:x.text}))));
 console.log('Upload status:',await page.locator('#ingest-status').innerText(),'warnings:',await page.locator('#ingest-errors').innerText());
 assert.match(await page.locator('#ingest-status').innerText(),/4 added/);
 assert.match(ocrResponses[0].text,/Neptune.*27 hours/i);
 assert.match(ocrResponses[1].text,/room\s*12/i);
 assert.match(ocrResponses[2].text,/NOTE\s*42/i);
 assert.match(ocrResponses[3].text,/Neptune.*27 hours/i);
 await page.locator('#ocr-all').check();
 await page.locator('#file-input').setInputFiles({name:'mixed.pdf',mimeType:'application/pdf',buffer:scannedPdfFixture(Buffer.from(img.handwritten.jpeg,'base64'),{native:true})});
 await page.waitForFunction(()=>/1 added/.test(document.querySelector('#ingest-status').textContent),null,{timeout:120_000});
 assert.match(ocrResponses[4].text,/room\s*12/i);
 for(const name of ['printed.png','handwriting.png','handdrawn.png','scanned.pdf'])await page.getByRole('checkbox',{name:'Include '+name}).uncheck();
 await page.locator('#library-panel [data-close]').click();await page.locator('#query').fill('room notebook');await page.locator('#send').click();
 await page.locator('.citation-row button').first().waitFor();
 assert.match(await page.locator('.citation-row').innerText(),/mixed.pdf · p. 1 · OCR/);
 await page.locator('.citation-row button').first().click();assert.match(await page.locator('#citation-location').innerText(),/OCR.*Verify against original/);
 assert.match(await page.locator('#citation-text').innerText(),/room\s*12/i);
 assert.deepEqual(unexpected,[]);
 console.log('Confirmed native OCR on '+ocrResponses.length+' images/pages; mixed PDF citation and local-only traffic.');
 }finally{await browser.close();await new Promise(r=>server.close(r));}
});
