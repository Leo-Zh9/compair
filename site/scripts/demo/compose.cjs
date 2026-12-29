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
const sequence=[
 [8,11.4,'overview','Find the changes.','Shape, placement, additions and removals.',[1.08,720,405],[1.40,850,400]],
 [11.4,15,'moved','Check what moved.','Rear carriage · 70 mm',[1.65,520,420],[2.02,320,405]],
 [15,18.1,'added','See what was added.','Cable guide · 0 → 1',[1.9,350,440],[2.15,310,430]],
 [18.1,21.2,'removed','Catch a missing support.','Leg assembly · 4 → 3',[1.7,390,470],[2.08,320,480]],
 [21.2,25.1,'bom','Check the quantities.','The bill of materials updates with the revision.',[1.25,900,410],[1.72,1030,453]],
 [25.1,28.8,'parts','Remove the visual clutter.','Hide unchanged parts in one step.',[1.3,900,370],[1.45,720,410],'filtered',26.85,[1040,310,1187,315]],
 [28.8,32.2,'shared','Send the view to your team.','The link keeps your selection and hidden parts.',[1.14,720,405],[1.41,900,312]],
 [32.2,35.2,'doom','Review real hardware, too.','DoomCube · new frame crossbars',[1.13,720,405],[1.28,520,420]]
];
function header(a,b,dt,num){rise(dt,28,()=>{text(num,120,78,31,A,'numbers');text(a,202,80,58,W);text(b,203,135,31,G)});mark(1760,47,40)}
function screen(scene){
 const [start,stop,name,title,subtitle,a,b,after,click,pos]=scene;let dt=t-start,u=cl(dt/(stop-start)),m=e(u);
 let z=mix(a[0],b[0],m)+.017*dt,xx=mix(a[1],b[1],m),yy=mix(a[2],b[2],m),scale=z*1.11,w=1680,h=850;
 const mx=(a,b)=>Math.max(a,b)+Math.log1p(Math.exp(-Math.abs(a-b)/8))*8,fit=(x,min,max)=>-mx(-max,-mx(min,x));xx=fit(xx,w/2/scale,1440-w/2/scale);yy=fit(yy,h/2/scale,810-h/2/scale);
 g.save();g.translate(960,594);rounded(-840,-425,w,h,22);g.clip();rect(-840,-425,w,h,B);g.scale(scale,scale);g.translate(-xx,-yy);g.drawImage(assets[name],0,0,1440,810);
 if(after){g.save();g.globalAlpha*=r(click,click+.15);g.drawImage(assets[after],0,0,1440,810);g.restore()}
 if(pos){let p=e((dt-.5)/(click-start-.5));g.save();g.globalAlpha*=e(dt/.3)*(1-r(click+.1,click+.45));pointer(mix(pos[0],pos[2],p),mix(pos[1],pos[3],p),t-click);g.restore()}
 g.restore();g.strokeStyle='#3b3b3e';g.lineWidth=1.6;rounded(120,169,w,h,22);g.stroke();header(title,subtitle,dt,'0'+(sequence.indexOf(scene)+1));rect(120,1042,1680,3,'#27272a');rect(120,1042,1680*cl((t-8)/27.2),3,A)
}
async function hero(){
 let im=await loadImage('cut/rmain/'+Math.min(245,frame)+'.png'),sz=1020+8*t;
 g.drawImage(im,1400-sz/2,559-sz/2,sz,sz);g.save();g.translate(125-4*t,0);mark(0,100,53);text('Compair',73,148,63,W,'strong');text('One revision.',0,435,133,W,'strong');rise(t-.28,45,()=>text('Four changes.',0,580,120,A,'strong'));rise(t-1.2,24,()=>text('Review every one in 3D.',0,713,51,W));text('GANTRY   /   DESIGNED SAMPLE',4,951,26,G,'numbers','left',.035);g.restore()
}
async function plates(){
 const idx=Math.min(245,Math.max(0,frame-240)),ims=await Promise.all([99,9].map(id=>loadImage('cut/r'+id+'/'+idx+'.png'))),sz=827+13*(t-4);
 text('A new 26 mm opening.',960,119,72,W,'strong','center');
 for(let k=0;k<2;k++){let x=500+k*920;g.drawImage(ims[k],x-sz/2,580-sz/2,sz,sz);text(k?'NEW REVISION':'OLD REVISION',x,968,29,k?A:G,'numbers','center',.035)}rect(959,300,2,580,'#303033');text('One shape change · two carriage plates',960,181,36,G,'sans','center');
}
function closing(){let dt=t-35.2;g.save();g.translate(960,513);g.scale(1.05-.015*dt,1.05-.015*dt);mark(-437,-111,151,(1-e(dt/.8))*10);text('Compair',-243,27,185,W,'strong','left',-.064);rise(dt-.17,25,()=>text('Review STEP changes in 3D.',0,151,55,W,'sans','center'));rise(dt-.52,18,()=>text('compair-cad.vercel.app',0,250,38,A,'numbers','center',-.02));g.restore()}
async function draw(i){frame=i;t=i/60;rect(0,0,1920,1080,B);
 if(t<4.15){g.save();g.globalAlpha=1-r(3.8,4.15);await hero();g.restore()}
 if(t>=3.9&&t<8.16){g.save();g.globalAlpha=r(3.9,4.18)*(1-r(7.86,8.16));await plates();g.restore()}
 for(let scene of sequence){const [a,b]=scene;if(t>=a-.12&&t<b+.12){g.save();g.globalAlpha=r(a-.12,a+.12)*(1-r(b-.12,b+.12));screen(scene);g.restore()}}
 if(t>=35.08){g.save();g.globalAlpha=r(35.08,35.39);closing();g.restore()}
}
(async()=>{for(let n of new Set(sequence.flatMap(s=>[s[2],s[7]]).filter(Boolean)))assets[n]=await loadImage('cut/'+n+'.png');if(process.argv.length>2){for(let i of process.argv.slice(2)){await draw(+i);fs.writeFileSync('cut/proof'+i+'.jpg',c.toBuffer('image/jpeg',92))}return}
for(let i=0;i<2280;i++){await draw(i);if(i%120===0)console.error(i);if(!process.stdout.write(c.data()))await once(process.stdout,'drain')}})().catch(e=>{console.error(e);process.exit(1)})
