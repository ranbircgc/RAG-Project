// Small transparent synthetic retrieval regression; not a general accuracy benchmark.
import {retrieve} from '../engine.mjs';
const rows=[
 ['atlas','Atlas battery calibration requires 17 cycles at room temperature.','engineering.pdf'],
 ['rollback','Atlas deployment rollback requires two independent approvals.','deployment.md'],
 ['budget','Finance approved project budget 75000 rupees.','finance.md'],
 ['printer','The office printer uses cyan toner.','hardware.txt'],
 ['orion','Orion project launch date is 23 March.','schedule.docx'],
 ['protocol','Service identifier XR-17 controls the bench test sequence.','manual.pdf'],
 ['policy','The refund policy allows returns within 14 days.','store.txt'],
 ['punjabi','ਚੰਡੀਗੜ੍ਹ ਇਲਾਕੇ ਦਾ ਤਾਪਮਾਨ 25 ਡਿਗਰੀ ਹੈ।','weather.txt'],
 ['hindi','दिल्ली कार्यालय का समय सुबह नौ बजे है।','office.txt'],
 ['es','La biblioteca acepta devoluciones hasta el viernes.','biblioteca.txt']
];
const chunks=rows.map(([id,text,name])=>({id,docId:id,text,name,page:null,number:1}));
const questions=[
 ['Atlas battery calibration','atlas'],['Atlas deployment rollback','rollback'],
 ['75000 rupees','budget'],['cyan toner','printer'],['Orion launch date','orion'],
 ['XR-17','protocol'],['14 days return refund','policy'],['ਚੰਡੀਗੜ੍ਹ ਤਾਪਮਾਨ','punjabi'],
 ['दिल्ली कार्यालय समय','hindi'],['biblioteca devoluciones','es'],
 ['What is quantum entanglement?',null],['Who invented gyroscope?',null],
 ['Neptune orbital radius',null],['Recipe for lasagna',null],['Where was Socrates born?',null]
];
function oldRank(q){
 const tokens=t=>(t.toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g)||[]).filter(w=>w.length>2);
 const qt=tokens(q),ranked=chunks.map(c=>{const ct=tokens(c.text),f={};ct.forEach(t=>f[t]=(f[t]||0)+1);return {id:c.id,score:qt.reduce((a,t)=>a+(f[t]||0),0)/Math.sqrt(ct.length||1)+qt.filter(t=>f[t]).length*.35};}).sort((a,b)=>b.score-a.score);
 const matches=ranked.filter(r=>r.score>0);return (matches.length?matches:ranked).slice(0,5).map(c=>c.id);
}
function evaluate(rank){
 let top1=0,hit3=0,mrr=0,abstained=0,answerable=0,unknown=0;
 for(const [question,expected] of questions){
   const r=rank(question);
   if(!expected){unknown++;if(!r.length)abstained++;}
   else{answerable++;const i=r.indexOf(expected);if(i===0)top1++;if(i>=0&&i<3)hit3++;if(i>=0)mrr+=1/(i+1);}
 }
 return {top1:top1+'/'+answerable,hitAt3:hit3+'/'+answerable,mrr:Number((mrr/answerable).toFixed(3)),unanswerableCorrectAbstention:abstained+'/'+unknown};
}
const baseline=evaluate(oldRank),bm25=evaluate(q=>retrieve(chunks,q,{topK:5}).hits.map(c=>c.id));
console.log(JSON.stringify({fixture:'10 fictional passages, 10 answerable + 5 out-of-corpus questions; lexical modes only',baseline,bm25},null,2));
if(bm25.top1!=='10/10'||bm25.unanswerableCorrectAbstention!=='5/5')process.exitCode=1;
