import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import JSZip from '../../node_modules/jszip/lib/index.js';
import assert from 'node:assert/strict';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
const evidence=[];
const check=(name,fn)=>Promise.resolve().then(fn).then(()=>{evidence.push({name,status:'PASS'});console.log('PASS',name);});
await mkdir('tests/.generated',{recursive:true});
await build({entryPoints:['tests/worker.ts'],outfile:'tests/.generated/worker.mjs',bundle:true,format:'esm',platform:'browser',target:'es2022'});
const studyOrigin='https://loopdeck-study.salmon1124.chatgpt.site';
const mf=new Miniflare({modules:true,scriptPath:'tests/.generated/worker.mjs',compatibilityDate:'2026-05-15',d1Databases:{DB:'sync-test'},r2Buckets:['BUCKET'],bindings:{SYNC_ENABLED:'true',SYNC_PASSPHRASE:'local-fixture-only',ALLOWED_ORIGINS:'https://appassets.androidplatform.net, '+studyOrigin,ALLOW_NULL_ORIGIN:'true'}});
const db=await mf.getD1Database('DB'),bucket=await mf.getR2Bucket('BUCKET');
for(const f of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort())for(const sql of (await readFile('drizzle/'+f,'utf8')).split('--> statement-breakpoint'))if(sql.trim())await db.prepare(sql).run();
let token;
async function api(path,options={}){const headers=new Headers(options.headers);headers.set('Origin','null');if(token)headers.set('Authorization','Bearer '+token);return mf.dispatchFetch('https://sync.test/api/v1'+path,{...options,headers});}
async function login(){const r=await api('/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({passphrase:'local-fixture-only',deviceName:'local-test'})});assert.equal(r.status,200,await r.clone().text());token=(await r.json()).token;}
async function zip(title='Pack',id='test-pack',targetSize=0,date=new Date('2026-10-22T00:00:00Z')){
 const z=new JSZip();const pack={packVersion:1,packId:id,title,folders:[{id:'f',title:'Folder'}],modules:[{id:'m',folderId:'f',title:'Module',subject:'demo',questionIds:['q']}],questions:[{id:'q',moduleId:'m',type:'input',prompt:'A?',answer:'A'}]};
 const {modules,questions,...manifest}=pack;for(const [name,value]of Object.entries({manifest,modules,questions}))z.file(name+'.json',JSON.stringify(value),{date});
 if(targetSize){for(let i=0;i<3;i++)z.file(`padding-${i}.bin`,new Uint8Array(0),{date});const overhead=(await z.generateAsync({type:'uint8array',compression:'STORE'})).length;let left=targetSize-overhead;for(let i=0;i<3;i++){const size=Math.min(left,12*1024*1024);z.file(`padding-${i}.bin`,new Uint8Array(size),{date});left-=size;}assert.equal(left,0);}
 return z.generateAsync({type:'uint8array',compression:'STORE'});
}
async function upload(bytes,op=randomUUID(),id='test-pack'){return api('/packs/'+id+'/revisions',{method:'POST',headers:{'content-type':'application/zip','idempotency-key':op},body:bytes});}
let first;
try{
 await check('server defaults paused and rejects health/auth/pack writes before storage access',async()=>{
  for(const enabled of [undefined,'false']){
   const paused=new Miniflare({modules:true,scriptPath:'tests/.generated/worker.mjs',compatibilityDate:'2026-05-15',bindings:{ALLOW_NULL_ORIGIN:'true',...(enabled===undefined?{}:{SYNC_ENABLED:enabled})}});
   try{
    for(const [path,method]of [['/health','GET'],['/auth/login','POST'],['/auth/logout-all','POST'],['/packs','GET'],['/packs/p/revisions','POST'],['/packs/p/restore','POST']]){
     const r=await paused.dispatchFetch('https://sync.test/api/v1'+path,{method,headers:{Origin:'null',Authorization:'Bearer '+'a'.repeat(64)}});
     assert.equal(r.status,503);assert.deepEqual(await r.json(),{error:'sync_disabled'});assert.equal(r.headers.get('cache-control'),'no-store');
    }
   }finally{await paused.dispose();}
  }
 });
 await check('CORS null, Android and separate study Site; exact origins only and authentication retained',async()=>{
  for(const origin of ['null','https://appassets.androidplatform.net',studyOrigin]){
   const r=await mf.dispatchFetch('https://sync.test/api/v1/packs',{method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'authorization,content-type,idempotency-key,x-content-fingerprint,if-none-match'}});assert.equal(r.status,204);assert.equal(r.headers.get('access-control-allow-origin'),origin);assert.equal(r.headers.get('vary'),'Origin');
   const denied=await mf.dispatchFetch('https://sync.test/api/v1/packs',{headers:{Origin:origin}});assert.equal(denied.status,401);assert.equal(denied.headers.get('access-control-allow-origin'),origin);
  }
  for(const origin of ['https://evil.test',studyOrigin+'.evil.test','http://loopdeck-study.salmon1124.chatgpt.site',studyOrigin+':444']){
   const r=await mf.dispatchFetch('https://sync.test/api/v1/auth/login',{method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'content-type'}});assert.equal(r.status,403);assert.equal(r.headers.get('access-control-allow-origin'),null);
  }
  const badHeader=await mf.dispatchFetch('https://sync.test/api/v1/auth/login',{method:'OPTIONS',headers:{Origin:studyOrigin,'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'x-unapproved'}});assert.equal(badHeader.status,403);
 });
 await check('unauthenticated operations denied; login and indefinite token',async()=>{assert.equal((await api('/packs')).status,401);await login();const r=await api('/auth/me');assert.equal(r.status,200);assert.equal((await r.json()).expiresAt,null);});
 await check('valid ZIP stored with exact SHA-256 and downloaded bytes',async()=>{const bytes=await zip();const r=await upload(bytes);assert.equal(r.status,201,await r.clone().text());first=await r.json();assert.equal(first.sha256,createHash('sha256').update(bytes).digest('hex'));const get=await api(`/packs/test-pack/revisions/${first.revision}/download`);assert.equal(get.status,200);assert.deepEqual(Buffer.from(await get.arrayBuffer()),Buffer.from(bytes));});
 await check('HTTP retry and timestamp-only ZIP changes do not duplicate history',async()=>{const bytes=await zip();const op=randomUUID();const a=await (await upload(bytes,op)).json(),b=await(await upload(bytes,op)).json();assert.equal(a.revision,first.revision);assert.deepEqual(a,b);const c=await(await upload(await zip('Pack','test-pack',0,new Date('2026-10-23T00:00:00Z')))).json();assert.equal(c.revision,first.revision);});
 await check('idempotency key cannot be reused for different semantic content',async()=>{const op=randomUUID();assert.equal((await upload(await zip('A'),op)).status,201);assert.equal((await upload(await zip('B'),op)).status,409);});
 await check('concurrent commits produce ordered unique revisions',async()=>{const a=await zip('Concurrent A'),b=await zip('Concurrent B');const responses=await Promise.all([upload(a),upload(b)]);for(const r of responses)assert.equal(r.status,201);const rows=await Promise.all(responses.map(r=>r.json()));assert.notEqual(rows[0].revision,rows[1].revision);const head=(await(await api('/packs')).json()).packs[0];assert.equal(head.revision,Math.max(...rows.map(r=>r.revision)));});
 await check('first-setup conditional creation cannot overwrite a concurrently existing cloud pack',async()=>{const bytes=await zip('Initial','initial-race');const send=()=>api('/packs/initial-race/revisions',{method:'POST',headers:{'content-type':'application/zip','idempotency-key':randomUUID(),'if-none-match':'*'},body:bytes});const results=await Promise.all([send(),send()]);assert.deepEqual(results.map(r=>r.status).sort(),[201,412]);assert.equal((await(await api('/packs/initial-race/revisions')).json()).revisions.length,1);});
 await check('exactly ten revisions retained; restore always creates a new head',async()=>{for(let i=0;i<12;i++){const r=await upload(await zip('Version '+i));assert.equal(r.status,201,await r.clone().text());}const history=(await(await api('/packs/test-pack/revisions')).json()).revisions;assert.equal(history.length,10);const r=await api('/packs/test-pack/restore',{method:'POST',headers:{'content-type':'application/json','idempotency-key':randomUUID()},body:JSON.stringify({revision:history[0].revision})});assert.equal(r.status,201,await r.clone().text());assert.ok((await r.json()).revision>history[0].revision);assert.equal((await(await api('/packs/test-pack/revisions')).json()).revisions.length,10);});
 await check('malformed ZIP and Pack ID mismatch rejected',async()=>{assert.equal((await upload(new Uint8Array([1,2,3]))).status,422);assert.equal((await upload(await zip('Other','other'))).status,422);});
 await check('CRC corruption of otherwise valid JSON is rejected',async()=>{const bytes=await zip();const offset=Buffer.from(bytes).indexOf(Buffer.from('A?'));assert.ok(offset>0);bytes[offset]=66;assert.equal((await upload(bytes)).status,422);});
 await check('32 MiB valid ZIP roundtrip; 32 MiB + 1 rejected',async()=>{const bytes=await zip('Boundary','boundary',32*1024*1024);assert.equal(bytes.length,32*1024*1024);const r=await upload(bytes,randomUUID(),'boundary');assert.equal(r.status,201,await r.clone().text());const row=await r.json(),get=await api(`/packs/boundary/revisions/${row.revision}/download`);assert.equal(createHash('sha256').update(Buffer.from(await get.arrayBuffer())).digest('hex'),row.sha256);assert.equal((await upload(new Uint8Array(32*1024*1024+1))).status,413);});
 await check('missing R2 object is reported; same content upload repairs it',async()=>{const head=await db.prepare("SELECT r.* FROM cloud_heads h JOIN cloud_revisions r USING(pack_id,revision) WHERE pack_id='test-pack'").first();await bucket.delete(head.object_key);assert.equal((await api(`/packs/test-pack/revisions/${head.revision}/download`)).status,503);const r=await upload(await zip(head.title));assert.equal(r.status,201);assert.ok((await r.json()).revision>head.revision);});
 await check('orphan cleanup failure persists retry and later succeeds',async()=>{await bucket.put('orphan','dummy');await db.prepare('INSERT INTO cloud_objects VALUES(?,?)').bind('orphan',Date.now()-90000000).run();await mf.dispatchFetch('https://sync.test/__test/gc',{headers:{'x-fail-delete':'1'}});const row=await db.prepare("SELECT * FROM cloud_garbage WHERE object_key='orphan'").first();assert.equal(row.attempts,1);assert.ok(await bucket.head('orphan'));await db.prepare("UPDATE cloud_garbage SET next_attempt=0 WHERE object_key='orphan'").run();await mf.dispatchFetch('https://sync.test/__test/gc');assert.equal(await bucket.head('orphan'),null);});
 await check('local logout revokes token, login survives until global logout',async()=>{const old=token;assert.equal((await api('/auth/logout',{method:'POST'})).status,200);assert.equal((await api('/auth/me')).status,401);await login();assert.notEqual(token,old);assert.equal((await api('/auth/logout-all',{method:'POST'})).status,200);assert.equal((await api('/auth/me')).status,401);});
 await check('login failure rate is persisted',async()=>{for(let i=0;i<6;i++){const r=await api('/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({passphrase:'wrong',deviceName:'test'})});if(i===5){assert.equal(r.status,429);assert.ok(Number(r.headers.get('retry-after'))>0);}}});
}finally{await writeFile('tests/.generated/results.json',JSON.stringify({environment:'local workerd / Miniflare D1 + R2; not public Sites',tests:evidence},null,2));await mf.dispose();}
