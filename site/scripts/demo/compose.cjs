const path=require('node:path');
const {createCanvas,loadImage,GlobalFonts}=require('@napi-rs/canvas'),fs=require('fs'),{once}=require('events');
for (let [name,f] of Object.entries({sans:'sans/Geist-Medium',strong:'sans/Geist-SemiBold',numbers:'mono/GeistMono-Regular'}))GlobalFonts.registerFromPath(path.join(__dirname,'../../node_modules/geist/dist/fonts/geist-'+f+'.ttf'),name);
let c=createCanvas(1920,1080),g=c.getContext("2d"),t,frame,assets={};
const blurFrame=createCanvas(1920,1080),bg=blurFrame.getContext('2d');
let W='#f7f7f7',A='#ff8838',G='#afafb3',B='#0a0a0a';
const cl=x=>Math.max(0,Math.min(1,x)),e=x=>.5-.5*Math.cos(cl(x)*Math.PI),r=(a,b)=>e((t-a)/(b-a)),mix=(a,b,s)=>a+(b-a)*s;
function rect(x,y,w,h,c){g.fillStyle=c;g.fillRect(x,y,w,h)}
function text(str,x,y,size,col=W,font='sans',align='left',tracking=-.042){
 g.font=size+'px '+font;g.letterSpacing=size*tracking+'px';g.textAlign=align;g.fillStyle=col;g.fillText(str,x,y);g.letterSpacing="0px";
}
function mark(x,y,size,d=0){
 g.save();g.translate(x,y);g.scale(size/24,size/24);g.strokeStyle=W;g.lineWidth=2;g.strokeRect(1-d,1-d,13,13);rect(9+d,9+d,15,15,W);g.restore()
}
function rise(timer,dist,fn){
 let p=1-(1-cl(timer/.56))**4;if(p===0)return;
 g.save();g.globalAlpha*=cl(timer/.25);g.translate(0,(1-p)*dist);fn();g.restore();
}
function rounded(x,y,w,h,r){g.beginPath();g.roundRect(x,y,w,h,r);g.closePath()}
function pointer(x,y,dt){
 g.save();g.translate(x,y);g.scale(1.12,1.12);
 if(dt>=0&&dt<.4){let p=dt/.4;g.save();g.globalAlpha*=1-p;g.strokeStyle=A;g.lineWidth=4;g.beginPath();g.arc(0,0,10+48*e(p),0,7);g.stroke();g.restore()}
 let sc=1-.17*Math.exp(-Math.pow(dt/.071,2));g.scale(sc,sc);
 g.shadowBlur=9;g.shadowColor='#000b';g.shadowOffsetY=3;g.beginPath();g.moveTo(0,0);g.lineTo(1,41);g.lineTo(11,31);g.lineTo(21,49);g.lineTo(29,45);g.lineTo(20,27);g.lineTo(37,26);g.closePath();g.lineJoin='round';g.strokeStyle=B;g.lineWidth=4;g.stroke();g.fillStyle=W;g.fill();g.restore()
}
async function intro(){
 let k=frame, pic=await loadImage('cut/r0/'+k+'.png');
 let sz=1125-39*t+140*r(3.38,4.18);
 let cx=1375-13*t;
 g.drawImage(pic,cx-sz/2,542-sz/2,sz,sz);
 g.save();g.translate(115-12*t,0);
 mark(10,101,52);text('datum',79,148,62,W,'strong','left',-.061);
 text("58 parts.",0,458,154,W,'strong','left',-.069);
 rise(t-.23,54,()=>text('6 reshaped.',0,610,148,A,'strong','left',-.069));
 rise(t-1.16,35,()=>text('What changed in the latch?',7,745,56,W,'sans'));
 rise(t-1.8,18,()=>text('CLOCKWORK2    /    STEP REVIEW',9,951,27,G,'numbers','left',.04));g.restore()
}
function ui(){
 let a=r(4.32,5.69),b=r(5.93,6.94),d=r(6.92,7.86),f=r(8.01,9.06),h=r(9.27,10.33),j=r(10.47,11.52);
 function pan(...keys){return [a,b,d,f,h,j].reduce((x,k,i)=>x+(keys[i+1]-keys[i])*k,keys[0])}
 let zoom=pan(1.08,2.25,1.30,2.16,1.31,1.83,2.30)+.03*Math.sin((t-4)*3.05)+.014*(t-4);
 let xx=pan(720,896,560,320,405,325,320)+7*Math.sin((t-4)*2.33),yy=pan(405,580,403,646,405,640,400);
 let u=cl((t-3.68)/.52), sc=1-.09*(1-e(u)),y0=568+(1-e(u))*170;
 g.save();g.translate(960,y0);g.scale(sc,sc);
 const w=1680,hgt=884;
 g.save();rounded(-840,-442,w,hgt,23);g.clip();rect(-840,-442,w,hgt,B);
 let z=zoom*1.095;
 const mx=(a,b)=>Math.max(a,b)+Math.log1p(Math.exp(-Math.abs(a-b)/8))*8,fit=(x,min,max)=>-mx(-max,-mx(min,x));
 xx=fit(xx,w/2/z,1440-w/2/z);yy=fit(yy,hgt/2/z,810-hgt/2/z);
 const show=(name,alpha)=>{if(alpha<=0)return;g.save();g.globalAlpha*=alpha;g.drawImage(assets[name],-xx*z,-yy*z,1440*z,810*z);g.restore()};
 if(t<5.94)show('empty',1);
 if(t<8.25)show('select',r(5.75,5.94));
 if(t<10.71)show('single',r(8,8.24));show('dual',r(10.5,10.7));
 let p=r(4.43,5.71),q=r(6.17,7.93),s=r(9.26,10.45);
 let x=1170-420*p-632*q+28*s,y=301+301*p+129*q+52*s-74*Math.sin(p*Math.PI)-78*Math.sin(q*Math.PI)-14*Math.sin(s*Math.PI);
 g.globalAlpha*=r(4.11,4.5)*(1-r(10.68,11.15));
 pointer((x-xx)*z,(y-yy)*z,t-(t<7?5.75:t<9.25?8:10.5));g.restore();
 rounded(-840,-442,w,hgt,23);g.lineWidth=2;g.strokeStyle='#454548';g.stroke();g.restore();
 let stamps=[3.76,6.55,9.13,11.95];
 for(let i=0;i<3;i++)if(t>=stamps[i]&&t<stamps[i+1]){
  let fade=r(stamps[i],stamps[i]+.2)*(1-r(stamps[i+1]-.2,stamps[i+1]));
  g.save();g.globalAlpha*=fade;
  text('0'+(i+1),123,84,34,A,'numbers');text(['Select the latch.','Isolate it from the assembly.','Compare revisions side by side.'][i],206,84+14*(1-fade),52,W);
  g.restore()
 }
 mark(1754,50,40);
 rect(120,1043,1680,3,'#28282a');rect(120,1043,1680*cl((t-4)/8),3,A)
}
async function pair(){
 let i=frame-702;
 const [old,now]=await Promise.all([99,19].map(id=>loadImage('cut/r'+id+'/'+i+'.png')));
 const sz=763+12*(t-12)+82*r(17.55,18.2);
 for(let k=0;k<2;k++){
  let x=525+870*k;g.drawImage(k?now:old,x-sz/2,543-sz/2,sz,sz);
 }
 rect(959,244,2,584,'#2e2e30');
 rise(t-11.93,25,()=>text('Latch volume',960,118,65,W,'sans','center'));
 for(let k=0;k<2;k++){
 let x=525+870*k;
 rise(t-12.19-k*.19,25,()=>{text(k?'NEW REVISION':'OLD REVISION',x,875,28,k?A:G,'numbers','center',.06);text(k?'2,951.1 mm³':'2,920.3 mm³',x,962,67,W,'sans','center')});
 }
 let p=r(13.8,14.26);
 g.save();g.globalAlpha*=p;rect(578,144,764*p,2,A);g.restore();
 rise(t-14.08,20,()=>text('+1.05%',960,215,50,A,'sans','center'));
}
function end(){
 const a=t-18,z=1.03-.04*a+.1*(1-r(18,18.63));
 g.save();g.translate(960,524);g.scale(z,z);
 mark(-347,-113,151,(1-r(17.84,18.67))*11);text('datum',-151,25,185,W,'strong','left',-.064);
 rise(a-.14,38,()=>text('Review STEP changes in 3D.',0,143,54,W,'sans','center'));
 rise(a-.48,23,()=>text('datum-diff.vercel.app',0,238,37,A,'numbers','center',-.024));g.restore();
}
function layer(alpha,fn){if(alpha>0){g.save();g.globalAlpha=alpha;fn();g.restore()}}
async function draw(k){
 frame=k;t=k/60;rect(0,0,1920,1080,B);
 if(t<4.17){g.save();g.globalAlpha=1-r(3.55,3.88);await intro();g.restore()}
 if(t>=3.68&&t<12.10){
 let T=t;
 const blur=[[4.4,5.6],[6,7.9],[8.1,8.98],[9.4,10.26],[10.55,11.47]].some(([a,b])=>T>=a&&T<=b);
 if(blur){
 const out=g;
 for(let a of [-.24,0,.24]){
   t=T+a/60;g=bg;rect(0,0,1920,1080,B);g.save();ui();g.restore();
   g=out;g.globalAlpha=a<0?1:a>0?.25:.667;g.drawImage(blurFrame,0,0);g.globalAlpha=1;
 }
 t=T;
 }else layer(r(3.7,4.04)*(1-r(11.68,12.08)),ui);
}
 if(t>=11.7&&t<18.2){g.save();g.globalAlpha=r(11.70,12.05)*(1-r(17.75,18.16));await pair();g.restore()}
 layer(r(17.91,18.22),end);
}
(async()=>{
 for(let n of ['empty','select','single','dual'])assets[n]=await loadImage('cut/'+n+'.png');
 if(process.argv[2]){
 for(let k of process.argv.slice(2)){await draw(+k);fs.writeFileSync('cut/p'+k+'.jpg',c.toBuffer('image/jpeg',93))}return}
 for(let i=0;i<1260;i++){if(i%60===0)console.error(i);await draw(i);if(!process.stdout.write(c.data()))await once(process.stdout,'drain')}
})().catch(e=>{console.error(e);process.exit(1)})
