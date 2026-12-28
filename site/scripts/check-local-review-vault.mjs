import assert from "node:assert/strict";
import { chromium } from "playwright";
import { build } from "esbuild";

const bundle = await build({ stdin: { contents: 'export * from "./src/lib/localReviewVault.ts"; export { decisionScope, decisionDigest } from "./src/lib/reviewDecisionStore.ts";',
  resolveDir: new URL("../", import.meta.url).pathname }, bundle: true, write: false,
  format: "iife", globalName: "vault", platform: "browser" });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
  args: ["--no-sandbox"] });
try {
  const context = await browser.newContext();
  const external = [];
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://vault.test") { external.push(url.origin); return route.abort(); }
    return route.fulfill({ contentType: "text/html", body: "<html><body></body></html>" });
  });
  const open = async () => {
    const page = await context.newPage();
    await page.goto("https://vault.test/");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(() => {
      window.fixture = (head = "b", settings = { base:"mm", head:"mm", tolerance:.15, precision:"auto" }) => {
        const files = [new File(["a"],"base.obj", {type:"text/plain",lastModified:10}),
          new File([head],"revision.obj",{type:"text/plain",lastModified:20})];
        const report = { mode:"approximate", registration:null, reframed_placements:0, symmetric_spins:0,
          counts:{geometry_modified:1}, changes:[{category:"geometry_modified",name:"part",occ:{base:[],head:[]}}], bom:[], geometry_bom:[], impacted_assemblies:[] };
        const scene = {base:[],head:[],meshes:[],pairs:[],registration:null};
        return {consent:true, title:"Private model", files, pairs:[{settings,report,scene,decisions:{0:"investigate"}}]};
      };
      window.scopeFor = async input => {
        const [a,b] = await Promise.all(input.files.map(async f => ({sha256:await vault.decisionDigest(new Uint8Array(await f.arrayBuffer())),extension:"obj"})));
        const p = input.pairs[0];
        return vault.decisionScope({kind:"local",base:a,head:b,settings:p.settings},p.report,p.scene);
      };
      window.mutate = async (id, fn) => {
        const db = await new Promise((resolve,reject) => {
          const request = indexedDB.open(vault.LOCAL_VAULT_DB,1);
          request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
        });
        await new Promise((resolve,reject) => {
          const tx = db.transaction(vault.LOCAL_VAULT_STORE,"readwrite");
          const store = tx.objectStore(vault.LOCAL_VAULT_STORE);
          const request = store.get(id);
          request.onsuccess = () => store.put(fn(request.result));
          tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
        });
        db.close();
      };
      window.attempt = async fn => { try { await fn(); return "ok"; } catch (e) { return e.code; } };
    });
    return page;
  };
  const page = await open();
  assert.equal(await page.evaluate(() => attempt(() => vault.saveLocalReview({...fixture(),consent:false}))), "invalid");
  assert.deepEqual(await page.evaluate(async () => {
    const results=[];
    for (const field of ["base", "head"]) {
      for (const malformed of [["mm"], {unit:"mm"}, null]) {
        const input=fixture(); input.pairs[0].settings[field]=malformed;
        results.push(await attempt(()=>vault.saveLocalReview(input)));
      }
    }
    return results;
  }),Array(6).fill("invalid"));
  const [a,b,c] = await page.evaluate(async () => [await vault.saveLocalReview(fixture()),
    await vault.saveLocalReview(fixture("c")),await vault.saveLocalReview(fixture())]);
  assert.equal(new Set([a.id,b.id,c.id]).size,3);
  assert.match(a.id,/^[a-f0-9]{32}$/);
  const fresh = await open();
  assert.deepEqual(await fresh.evaluate(async ids => {
    const out=[];
    for(const id of ids) {
      const r=await vault.openLocalReview(id);
      out.push([await r.files[1].text(), r.files[1].name,r.files[1].lastModified,r.settings[0].tolerance,
        r.decisionsFor(0,await scopeFor(fixture(await r.files[1].text())))]);
    }
    return out;
  },[a.id,b.id,c.id]),[["b","revision.obj",20,.15,{0:"investigate"}],["c","revision.obj",20,.15,{0:"investigate"}],["b","revision.obj",20,.15,{0:"investigate"}]]);
  assert.deepEqual(await fresh.evaluate(async id => {
    const r=await vault.openLocalReview(id);
    const different=fixture("c");
    const setting=fixture("b",{base:"mm",head:"mm",tolerance:.2,precision:"auto"});
    const reversed=fixture(); reversed.files.reverse();
    return [r.decisionsFor(0,await scopeFor(different)),r.decisionsFor(0,await scopeFor(setting)),
      r.decisionsFor(0,await scopeFor(reversed))];
  },a.id),[null, null, null]);
  assert.equal(await fresh.evaluate(async id => {
    await mutate(id,r => {r.blobs[1]=new Blob(["z"],{type:"text/plain"});return r;});
    return attempt(()=>vault.openLocalReview(id));
  },b.id),"corrupt");
  assert.equal(await fresh.evaluate(async id => {
    await mutate(id,r => {r.manifest.title="changed title";return r;});
    return attempt(()=>vault.openLocalReview(id));
  },c.id),"corrupt");
  await fresh.evaluate(async ids=>{for(const id of ids)await vault.deleteLocalReview(id)},[b.id,c.id]);
  assert.equal(await page.evaluate(id=>attempt(()=>vault.openLocalReview(id)),b.id),"missing");
  assert.equal(await page.evaluate(()=>attempt(()=>vault.openLocalReview("other"))),"invalid");
  // Recompute the manifest digest so strict scalar validation, rather than
  // checksum mismatch alone, rejects malformed units on restore.
  for (const field of ["base","head"]) {
    const malformed=await page.evaluate(()=>vault.saveLocalReview(fixture()));
    assert.equal(await fresh.evaluate(async ({id,field})=>{
      const db=await new Promise((resolve,reject)=>{
        const request=indexedDB.open(vault.LOCAL_VAULT_DB,1);
        request.onsuccess=()=>resolve(request.result); request.onerror=()=>reject(request.error);
      });
      const record=await new Promise((resolve,reject)=>{
        const request=db.transaction(vault.LOCAL_VAULT_STORE).objectStore(vault.LOCAL_VAULT_STORE).get(id);
        request.onsuccess=()=>resolve(request.result); request.onerror=()=>reject(request.error);
      });
      db.close();
      record.manifest.pairs[0].settings[field]=["mm"];
      record.manifestSha256=await vault.decisionDigest(new TextEncoder().encode(JSON.stringify(record.manifest)));
      await mutate(id,()=>record);
      return attempt(()=>vault.openLocalReview(id));
    },{id:malformed.id,field}),"corrupt");
    assert.equal(await fresh.evaluate(()=>attempt(()=>vault.listLocalReviews())),"corrupt");
    await page.evaluate(id=>vault.deleteLocalReview(id),malformed.id);
  }
  const multi = await page.evaluate(async()=>{
    const input=fixture();
    const next=fixture("d",{base:"cm",head:"mm",tolerance:.4,precision:"high"});
    next.pairs[0].decisions={0:"accepted"};
    input.files.push(next.files[1]);input.pairs.push(next.pairs[0]);
    const saved=await vault.saveLocalReview(input);
    return saved.id;
  });
  assert.deepEqual(await fresh.evaluate(async id=>{
    const r=await vault.openLocalReview(id);
    const a=await scopeFor(fixture());
    const b=await scopeFor(fixture("d",{base:"cm",head:"mm",tolerance:.4,precision:"high"}));
    return [await r.files[2].text(),r.settings[1],r.decisionsFor(0,a),r.decisionsFor(1,b),r.decisionsFor(0,b)];
  },multi),["d",{base:"cm",head:"mm",tolerance:.4,precision:"high"},{0:"investigate"},{0:"accepted"},null]);
  await page.evaluate(id=>vault.deleteLocalReview(id),multi);

  assert.equal(await page.evaluate(async()=>{
    const input=fixture();
    input.pairs[0].report.changes[0].category="geometry_inconclusive";
    input.pairs[0].decisions[0]="accepted";
    return attempt(()=>vault.saveLocalReview(input));
  }),"corrupt");
  assert.equal(await page.evaluate(async()=>{
    const input=fixture(); const a=new AbortController();
    const promise=attempt(()=>vault.saveLocalReview(input,a.signal)); a.abort();
    return promise;
  }),"aborted");
  assert.equal(await page.evaluate(async()=>{
    const old=Object.getOwnPropertyDescriptor(window,"indexedDB");
    Object.defineProperty(window,"indexedDB",{configurable:true,get(){throw new DOMException("blocked","SecurityError")}});
    try{return await attempt(()=>vault.listLocalReviews())}finally{
      if(old)Object.defineProperty(window,"indexedDB",old);else delete window.indexedDB;
    }
  }),"unavailable");
  const versioned=await page.evaluate(()=>vault.saveLocalReview(fixture()));
  assert.equal(await page.evaluate(async id=>{
    await mutate(id,r=>{r.manifest.version=2;return r});
    return attempt(()=>vault.openLocalReview(id));
  },versioned.id),"version");
  await page.evaluate(id=>vault.deleteLocalReview(id),versioned.id);
  assert.equal(await page.evaluate(async()=>{
    const a=new AbortController();a.abort();
    return attempt(()=>vault.saveLocalReview(fixture(),a.signal));
  }),"aborted");
  assert.equal(await page.evaluate(async()=>{
    const original=IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add=function(){throw new DOMException("simulated storage full","QuotaExceededError")};
    try{return await attempt(()=>vault.saveLocalReview(fixture()))}finally{IDBObjectStore.prototype.add=original}
  }),"quota");
  // Cancel after the actual IndexedDB add request is issued, rather than
  // only during hashing. Its subsequent error must not overwrite cancellation.
  assert.equal(await page.evaluate(async()=>{
    const a=new AbortController(), original=IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add=function(...args){const request=original.apply(this,args);a.abort();return request};
    try{return await attempt(()=>vault.saveLocalReview(fixture(),a.signal))}
    finally{IDBObjectStore.prototype.add=original}
  }),"aborted");
  // An unexpected abort exception must surface, even if the transaction's
  // terminal abort event later reports a different storage error.
  assert.equal(await page.evaluate(async()=>{
    const originalAdd=IDBObjectStore.prototype.add, originalAbort=IDBTransaction.prototype.abort;
    IDBObjectStore.prototype.add=function(){throw new DOMException("write failed","QuotaExceededError")};
    IDBTransaction.prototype.abort=function(){originalAbort.call(this);throw new DOMException("abort failed","OperationError")};
    try{return await attempt(()=>vault.saveLocalReview(fixture()))}
    finally{IDBObjectStore.prototype.add=originalAdd;IDBTransaction.prototype.abort=originalAbort}
  }),"unavailable");
  assert.equal(await page.evaluate(async()=> (await vault.listLocalReviews()).length),1);
  const saves=await Promise.all([page,fresh].map(p=>p.evaluate(async()=>Promise.all(Array.from({length:6},()=>attempt(()=>vault.saveLocalReview(fixture())))))));
  assert.equal(saves.flat().filter(x=>x==="ok").length,9);
  assert.equal(saves.flat().filter(x=>x==="capacity").length,3);
  assert.equal(await page.evaluate(async()=> (await vault.listLocalReviews()).length),10);
  const foreign = await browser.newContext();
  await foreign.route("https://vault.test/**", route=>route.fulfill({contentType:"text/html",body:"<html></html>"}));
  const externalPage=await foreign.newPage(); await externalPage.goto("https://vault.test/");
  await externalPage.addScriptTag({content:bundle.outputFiles[0].text});
  assert.equal(await externalPage.evaluate(async id=>{try{await vault.openLocalReview(id);return "ok"}catch(e){return e.code}},a.id),"missing");
  await foreign.close();
  assert.equal(await page.evaluate(async()=>{localStorage.setItem("other","keep");await vault.clearLocalReviews();return localStorage.getItem("other")}),"keep");
  assert.equal(await fresh.evaluate(async()=> (await vault.listLocalReviews()).length),0);
  assert.equal(await fresh.evaluate(async id=>attempt(()=>vault.openLocalReview(id)),a.id),"missing");
  // Exercise the real 100 MiB limit using actual IndexedDB blobs.
  // Two concurrent 50 MiB saves must fit exactly; an extra comparison must not.
  const halves=await Promise.all([page,fresh].map(p=>p.evaluate(async()=>{
    const input=fixture();
    const quarter=vault.LOCAL_VAULT_LIMITS.bytes/4;
    input.files=[new File([new Uint8Array(quarter)],"base.obj"),new File([new Uint8Array(quarter)],"revision.obj")];
    return vault.saveLocalReview(input);
  })));
  assert.equal(halves.reduce((sum,r)=>sum+r.bytes,0),100*1024*1024);
  assert.equal(await fresh.evaluate(()=>attempt(()=>vault.saveLocalReview(fixture()))),"capacity");
  assert.deepEqual(await page.evaluate(async()=> (await vault.listLocalReviews()).map(r=>r.bytes).sort()),[50*1024*1024,50*1024*1024]);
  // Removing an explicit saved session frees its capacity; no implicit eviction.
  await page.evaluate(id=>vault.deleteLocalReview(id),halves[0].id);
  const replacement=await fresh.evaluate(()=>vault.saveLocalReview(fixture()));
  assert.equal(replacement.bytes,2);
  assert.deepEqual(await page.evaluate(async()=> (await vault.listLocalReviews()).map(r=>r.bytes).sort((a,b)=>a-b)),[2,50*1024*1024]);
  await page.evaluate(()=>vault.clearLocalReviews());
  assert.equal(await fresh.evaluate(async()=> (await vault.listLocalReviews()).length),0);
  assert.deepEqual(external,[]);
  console.log("IndexedDB local vault: isolated A/B/duplicate sessions, exact decisions, failure and capacity checks passed");
} finally { await browser.close(); }
