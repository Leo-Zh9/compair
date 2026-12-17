const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const output=process.env.DATUM_UI_OUTPUT || path.resolve(__dirname,'../../../../.data/ui-review');
fs.mkdirSync(output,{recursive:true});
(async()=>{
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox','--enable-unsafe-swiftshader','--use-angle=swiftshader']});
 const errors=[]; const results=[];
 for(const [w,h] of [[1920,1080],[1440,900],[1024,768],[768,1024],[390,844],[320,568],[844,390]]){
  const page=await browser.newPage({viewport:{width:w,height:h},reducedMotion:'reduce',permissions:['clipboard-read','clipboard-write']});
  page.on('pageerror',e=>errors.push(`${w}: ${e.message}`));
  await page.goto(process.env.DATUM_UI_URL||'http://127.0.0.1:4173/',{waitUntil:'networkidle'});
  await page.locator('canvas').first().waitFor();
  await page.locator('.demo-change[aria-pressed="true"]').waitFor();
  assert.match(await page.locator('.demo-change[aria-pressed="true"]').textContent(),/HFSB5-2020-280/);
  for(const label of ['Removed','Moved','Quantity','Added']){
   await page.locator('.demo-categories').getByRole('button',{name:new RegExp('^'+label)}).click();
   await page.locator('.demo-change[aria-pressed="true"]').waitFor();
   assert.equal(await page.locator('.demo-change[aria-pressed="true"]').count(),1);
  }
  await page.getByRole('button',{name:'Compare',exact:true}).click();
  assert.equal(await page.locator('canvas').count(),2);
  const legend=await page.getByLabel('Change legend').boundingBox();
  for(const label of ['Old revision','New revision']){
   const r=await page.getByText(label,{exact:true}).boundingBox();
   assert.ok(r.y>=legend.y+legend.height-1,`legend overlap ${w}`);
  }
  await page.getByRole('button',{name:'Overlay',exact:true}).click();
  await page.waitForTimeout(500);
  await page.screenshot({path:`${output}/review-${w}.png`});
  for(const tab of ['Setup','Formats','Review']){
   await page.getByRole('button',{name:tab,exact:true}).click();
   const dims=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,width:innerWidth,body:document.body.scrollHeight,height:innerHeight}));
   assert.ok(dims.scroll<=w+1,`horizontal overflow ${w} ${tab} ${JSON.stringify(dims)}`);
   if(w>=1024) assert.ok(dims.body<=h+1,`vertical overflow ${w} ${tab}`);
   if(tab==='Setup'){
    await page.getByRole('button',{name:'Copy',exact:true}).click();
    assert.ok((await page.evaluate(()=>navigator.clipboard.readText())).includes('Leo-Zh9/datum@v0.4.0'));
   }
   await page.screenshot({path:`${output}/${tab.toLowerCase()}-${w}.png`});
  }
  results.push({viewport:`${w}x${h}`,status:'passed'});await page.close();
 }
 assert.deepEqual(errors,[]);await browser.close();fs.writeFileSync(path.join(output,'results.json'),JSON.stringify({results,errors},null,2));console.log(JSON.stringify(results));
})().catch(e=>{console.error(e);process.exit(1)});
