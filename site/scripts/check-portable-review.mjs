import assert from "node:assert/strict";
import { chromium } from "playwright";
import { build } from "esbuild";

const bundle = await build({ stdin: { contents: 'export * from "./src/lib/portableReview.ts"; export * from "./src/lib/localReviewVault.ts"; export { decisionScope, decisionDigest } from "./src/lib/reviewDecisionStore.ts";',
  resolveDir: new URL("../", import.meta.url).pathname }, bundle: true, write: false,
  format: "iife", globalName: "review", platform: "browser" });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
  args: ["--no-sandbox"] });
const external=[];
async function browserPage() {
  const context=await browser.newContext();
  await context.route("**/*",route=>{
    const url=new URL(route.request().url());
    if(url.origin!=="https://portable.test"){external.push(url.origin);return route.abort()}
    return route.fulfill({contentType:"text/html",body:"<html><body></body></html>"});
  });
  const page=await context.newPage();
  await page.goto("https://portable.test/");
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.evaluate(()=>{
    window.fixture=()=>{
      const files=["a","b","c"].map((text,i)=>new File([text],"model.obj",{type:"text/plain",lastModified:i+10}));
      const report={mode:"approximate",registration:null,reframed_placements:0,symmetric_spins:0,
        counts:{geometry_modified:1},changes:[{category:"geometry_modified",name:"part",occ:{base:[],head:[]}}],bom:[],geometry_bom:[],impacted_assemblies:[]};
      const scene={base:[],head:[],meshes:[],pairs:[],registration:null};
      return {includeOriginalFiles:true,title:"Review α",files,pairs:[
        {settings:{base:"mm",head:"mm",tolerance:.15,precision:"auto"},report,scene,decisions:{0:"investigate"}},
        {settings:{base:"cm",head:"mm",tolerance:.4,precision:"high"},report,scene,decisions:{0:"accepted"}}]};
    };
    window.scopeFor=async (input,index)=>{
      const [base,head]=await Promise.all([input.files[0],input.files[index+1]].map(async f=>({sha256:await review.decisionDigest(new Uint8Array(await f.arrayBuffer())),extension:"obj"})));
      const pair=input.pairs[index];
      return review.decisionScope({kind:"local",base,head,settings:pair.settings},pair.report,pair.scene);
    };
    window.attempt=async fn=>{try{await fn();return "ok"}catch(e){return e.code||e.name}};
    window.parse=async blob=>{
      const magicBytes=new TextEncoder().encode("COMPAIR-REVIEW").length;
      const hashOffset=magicBytes+5,headerSize=hashOffset+32;
      const header=new Uint8Array(await blob.slice(0,headerSize).arrayBuffer());
      const size=new DataView(header.buffer).getUint32(magicBytes+1,false);
      const text=await blob.slice(headerSize,headerSize+size).text();
      return {magicBytes,hashOffset,headerSize,header,size,text,metadata:JSON.parse(text),payload:blob.slice(headerSize+size)};
    };
    // Recompute header checksum so validation tests exercise schema/canonical
    // checks independently of the ordinary corruption checksum.
    window.repack=async (blob,encode)=>{
      const p=await parse(blob);
      const bytes=encode(p.metadata,p.text);
      const manifest=typeof bytes==="string"?new TextEncoder().encode(bytes):bytes;
      new DataView(p.header.buffer).setUint32(p.magicBytes+1,manifest.length,false);
      const sha=await review.decisionDigest(manifest);
      p.header.set(Uint8Array.from(sha.match(/../g),s=>parseInt(s,16)),p.hashOffset);
      return new Blob([p.header,manifest,p.payload]);
    };
  });
  return {page,context};
}

try {
  const {page,context}=await browserPage();
  const original=await page.evaluate(async()=>{
    const input=fixture();
    window.packageBlob=await review.exportPortableReview(input);
    const p=await parse(packageBlob);
    const list=await indexedDB.databases();
    return {data:[...new Uint8Array(await packageBlob.arrayBuffer())],meta:p.metadata,payload:await p.payload.text(),
      type:packageBlob.type,stored:list.some(db=>db.name===review.LOCAL_VAULT_DB),localStorage:localStorage.length};
  });
  assert.equal(original.meta.title,"Review α");
  assert.equal(original.payload,"abc");
  assert.equal(original.type,"application/octet-stream");
  assert.equal(original.stored,false);
  assert.equal(original.localStorage,0);
  assert.deepEqual(Object.keys(original.meta),["version","title","createdAt","files","pairs","bytes"]);
  assert.deepEqual(original.meta.files.map(f=>f.name),["model.obj","model.obj","model.obj"]);
  assert.equal(original.meta.bytes,3);
  assert.equal(await page.evaluate(()=>attempt(()=>review.exportPortableReview({...fixture(),includeOriginalFiles:false}))),"invalid");
  const {page:foreign,context:foreignContext}=await browserPage();
  assert.deepEqual(await foreign.evaluate(async data=>{
    // Export/import does not depend on IndexedDB.
    Object.defineProperty(window,"indexedDB",{configurable:true,get(){throw new DOMException("blocked","SecurityError")}});
    const blob=new Blob([Uint8Array.from(data)]);
    const opened=await review.openPortableReview(blob);
    const input=fixture();
    const scopes=await Promise.all([scopeFor(input,0),scopeFor(input,1)]);
    const altered=fixture();altered.pairs[0].settings.tolerance=.2;
    const mismatched=await scopeFor(altered,0);
    return {title:opened.title,files:await Promise.all(opened.files.map(async f=>[f.name,f.type,f.lastModified,await f.text()])),
      settings:opened.settings,decisions:[opened.decisionsFor(0,scopes[0]),opened.decisionsFor(1,scopes[1])],
      mismatch:[opened.decisionsFor(0,scopes[1]),opened.decisionsFor(0,mismatched),opened.decisionsFor(0,null)],localStorage:localStorage.length};
  },original.data),{title:"Review α",files:[["model.obj","text/plain",10,"a"],["model.obj","text/plain",11,"b"],["model.obj","text/plain",12,"c"]],
    settings:[{base:"mm",head:"mm",tolerance:.15,precision:"auto"},{base:"cm",head:"mm",tolerance:.4,precision:"high"}],
    decisions:[{0:"investigate"},{0:"accepted"}],mismatch:[null,null,null],localStorage:0});
  await foreignContext.close();

  assert.deepEqual(await page.evaluate(async()=>{
    const p=await parse(packageBlob);
    const changed=async fn=>{const header=p.header.slice();fn(header);return new Blob([header,packageBlob.slice(p.headerSize)])};
    const examples=[
      new Blob([]),await changed(h=>h[0]=0),await changed(h=>h[p.magicBytes]=2),
      await changed(h=>new DataView(h.buffer).setUint32(p.magicBytes+1,0xffffffff,false)),
      await changed(h=>h[p.hashOffset]^=1),packageBlob.slice(0,-1),new Blob([packageBlob,"x"]),
      new Blob([packageBlob.slice(0,-1),"x"]),
      await repack(packageBlob,(m,text)=>text.replace('"version":1','"version":1,"version":1')),
      await repack(packageBlob,m=>JSON.stringify({...m,id:"not-imported"})),
      await repack(packageBlob,m=>JSON.stringify({...m,version:2})),
      await repack(packageBlob,m=>JSON.stringify({...m,title:""})),
      await repack(packageBlob,m=>{m.files[0].name="../model.obj";return JSON.stringify(m)}),
      await repack(packageBlob,m=>{m.pairs[0].settings.base=["mm"];return JSON.stringify(m)}),
      await repack(packageBlob,m=>{m.pairs[0].settings.head=["mm"];return JSON.stringify(m)}),
      await repack(packageBlob,m=>{m.files[0].size=-1;return JSON.stringify(m)}),
      await repack(packageBlob,m=>{m.files[0].size=100*1024*1024;m.bytes=m.files[0].size+2;return JSON.stringify(m)}),
      await repack(packageBlob,m=>{m.files[0].sha256="0".repeat(64);return JSON.stringify(m)}),
      await repack(packageBlob,m=>{m.pairs[0].snapshot.decisions={"__proto__":"accepted",foo:"accepted"};return JSON.stringify(m)}),
      await repack(packageBlob,m=>JSON.stringify(m,null,2)),
      await repack(packageBlob,()=>Uint8Array.from([0xc3,0x28])),
      await repack(packageBlob,m=>{m.files[0].type="TEXT/PLAIN";return JSON.stringify(m)}),
    ];
    return Promise.all(examples.map(blob=>attempt(()=>review.openPortableReview(blob))));
  }),["corrupt","corrupt","version","corrupt","corrupt","corrupt","corrupt","corrupt",
    "corrupt","corrupt","version","corrupt","corrupt","corrupt","corrupt","corrupt","corrupt","corrupt","corrupt","corrupt","corrupt","corrupt"]);
  assert.equal(await page.evaluate(async()=>{
    const a=new AbortController(); const result=attempt(()=>review.openPortableReview(packageBlob,a.signal)); a.abort();return result;
  }),"aborted");
  assert.equal(await page.evaluate(async()=>{
    const a=new AbortController(); const result=attempt(()=>review.exportPortableReview(fixture(),a.signal)); a.abort();return result;
  }),"aborted");
  // Imported decisions are not automatically applied or persisted. Recompare,
  // then save explicitly with fresh identity and only matching actual scopes.
  assert.equal(await page.evaluate(async()=> (await review.listLocalReviews()).length),0);
  const candidate=await page.evaluate(async()=>{
    const input=fixture();
    const opened=await review.openPortableReview(packageBlob);
    input.files=opened.files;
    for(let i=0;i<input.pairs.length;i++)input.pairs[i].decisions=opened.decisionsFor(i,await scopeFor(input,i));
    const a=await review.saveLocalReview({...input,consent:true});
    const b=await review.saveLocalReview({...input,consent:true});
    return {ids:[a.id,b.id],count:(await review.listLocalReviews()).length};
  });
  assert.equal(new Set(candidate.ids).size,2);
  assert.equal(candidate.count,2);
  // Real production size boundary, with no test-only reduced limit.
  assert.deepEqual(await page.evaluate(async()=>{
    const input=fixture();
    const block=new Uint8Array(1024*1024);
    input.files=[new File(Array(50).fill(block),"base.obj"),new File(Array(50).fill(block),"head.obj")];
    input.pairs=input.pairs.slice(0,1);
    const blob=await review.exportPortableReview(input);
    const opened=await review.openPortableReview(blob);
    const over=new Blob([blob,block,block]);
    input.files[1]=new File([input.files[1],"x"],"head.obj");
    return [opened.bytes,...opened.files.map(f=>f.size),await attempt(()=>review.openPortableReview(over)),
      await attempt(()=>review.exportPortableReview(input))];
  }),[100*1024*1024,50*1024*1024,50*1024*1024,"capacity","capacity"]);
  await context.close();
  assert.deepEqual(external,[]);
  console.log("Portable review: explicit raw export, strict canonical package, independent browser transfer and exact decision scopes");
}finally{await browser.close()}
