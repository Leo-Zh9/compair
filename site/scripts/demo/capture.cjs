const {chromium}=require("playwright");
(async()=>{
const b=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox','--enable-unsafe-swiftshader','--use-angle=swiftshader']});
try{
const p=await b.newPage({viewport:{width:1440,height:810},deviceScaleFactor:2,reducedMotion:'reduce'});
await p.goto((process.env.DATUM_DEMO_URL||'http://127.0.0.1:3000/')+'compare/?sample=stealthburner-cw2');await p.locator('canvas').waitFor();
const shot=async name=>{await p.mouse.move(1,1);await p.waitForTimeout(1050);await p.screenshot({path:'cut/'+name+'.png'})};
let latch=p.getByText('Latch',{exact:true}).first();
console.log(await latch.boundingBox());await shot('select');await latch.click();await shot('empty');await latch.click();await shot('framed');
for(let [title,name] of [['Isolate','single'],['Side by side','dual']]){let btn=p.getByRole('button',{name:title,exact:true});console.log(await btn.boundingBox());await btn.click();await shot(name)}
}finally{await b.close()}
})()
