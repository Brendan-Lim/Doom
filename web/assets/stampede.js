/* Stampede scene · original pixel art and code · themed by window.T */
const T=Object.assign({mode:"right",hz:.40,scale:.74,wide:.56,win:"#BFE3F5",wall:"#FFFDF5",wall2:"#D9D6C6",ground:["#1E6B3A","#1E6B3A"],edge:"#2F8A4F",tuft:["#185A30","#2F8A4F"],shade:"#164D29",line:"#F8F2E4",sky:null,max:6},window.T);

const $=id=>document.getElementById(id),cv=$("cv");let g=cv.getContext("2d");const tag=$("tag"),reduced=matchMedia("(prefers-reduced-motion: reduce)").matches;
const APPS=[{n:"kutt",sign:"#2B59C3",bad:"100 first admins",ok:"one first admin"},{n:"dumbbudget",sign:"#7A4BC2",bad:"99 of 100 entries lost",ok:"all 100 kept"},{n:"wishlist",sign:"#D9772B",bad:"100 claims, 1 gift",ok:"one gift, one guest"}];
let bg=null,W,H,px,hz,bx,by,low,cur=0,state="ok",shake=0,swing=0,puffs=[],gen=0,raf=0,last=0,busy=0;const BW=92,BH=66;
let knight={x:0,y:0,tx:0,f:false},users=[];
let sig="";function size(){const r=$("scene").getBoundingClientRect();if(!r.width)return;
 px=Math.max(2,Math.min(T.max,Math.floor(Math.min(r.height*T.scale/66,r.width*(r.width<700?(T.wideM||T.wide):T.wide)/92))));
 if(T.mode!=="big"||r.width<900){const room=r.bottom-Math.max(r.top,$("go").parentElement.getBoundingClientRect().bottom);px=Math.max(2,Math.min(px,Math.floor((room-90)/80)))}
 const now=[r.width,r.height,px].join();if(now===sig)return;sig=now;W=Math.ceil(r.width/px);H=Math.ceil(r.height/px);cv.width=W;cv.height=H;const M=Math.ceil(54/px);bx=T.mode==="center"?Math.round(W/2-BW/2):Math.round(W*(r.width<700?.70:(T.cx||.72))-BW/2);by=Math.round(Math.max(BH+15,Math.min(r.width<900?H:H*.84,H-M-9)));low=H-M-1;hz=T.mode==="big"?by-Math.round(BH*(r.width<900?.36:.2)):Math.round(Math.max(H*T.hz,by-BH*.62));paint();if(bx+BW>W-10)bx=W-10-BW;
 knight.x=knight.tx=Math.min(W-18,bx+BW+4);knight.y=by+3;users.forEach(home);users.forEach(u=>{u.x=u.tx=u.hx;u.y=u.ty=u.hy});if(state==="bad")mass();else if(state==="ok2")queue();if(state!=="ok")users.forEach(u=>{u.x=u.tx;u.y=u.ty});place();draw()}
function home(u,i){if(T.mode==="center"){const L=i%2===0,k=i>>1,c=k%6,row=k/6|0,w=Math.max(20,bx*.72);u.hx=L?3+c/6*w+(row%2)*3:W-10-c/6*w-(row%2)*3;u.hy=hz+3+row*((low-hz-13)/4);return}const col=i%9,row=i/9|0,w=Math.max(40,bx*.62);u.hx=4+col/9*w+(row%2)*3;u.hy=hz+3+row*((low-hz-13)/5)}
for(let i=0;i<54;i++)users.push({x:0,y:0,tx:0,ty:0,c:{h:HR[i*7%5],f:SK[i*3%4],c:CL[i*5%6],l:"#243B55",k:"#0D1A12"},v:46+(i*37%30),p:i%4,in:false});
function place(){tag.style.left=(bx+BW/2)*px+"px";tag.style.top=(by-BH-5)*px+"px"}
function hex(a){return [1,3,5].map(i=>parseInt(a.slice(i,i+2),16))}
const BAY=[0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5];
function dither(c,x0,y0,w,h,st){const im=c.createImageData(w,h),P=st.map(hex);for(let y=0;y<h;y++)for(let x=0;x<w;x++){const t=y/Math.max(1,h-1)*(P.length-1),k=Math.min(P.length-1,Math.floor(t)+((t%1)>(BAY[(y%4)*4+x%4]+.5)/16?1:0)),q=(y*w+x)*4;im.data[q]=P[k][0];im.data[q+1]=P[k][1];im.data[q+2]=P[k][2];im.data[q+3]=255}c.putImageData(im,x0,y0)}
function paint(){bg=document.createElement("canvas");bg.width=W;bg.height=H;const c=bg.getContext("2d");if(T.sky)dither(c,0,0,W,hz+1,T.sky);
 (T.hills||[]).forEach(([col,amp,f,ph,up])=>{c.fillStyle=col;for(let x=0;x<W;x++){const y=hz-up-Math.round((Math.sin(x/f+ph)+Math.sin(x/f*.43+ph*2))*amp);c.fillRect(x,y,1,H-y)}});
 dither(c,0,hz,W,Math.max(1,H-hz),T.ground);c.fillStyle=T.edge;c.fillRect(0,hz,W,2);
 for(let i=0;i<70;i++){const x=(i*61+13)%W,y=hz+6+(i*37%Math.max(1,H-hz-8));c.fillStyle=T.tuft[i%3?0:1];c.fillRect(x,y,3,1);c.fillRect(x+1,y-1,1,1)}
 if(T.stars)for(let i=0;i<T.stars;i++){const x=(i*97+31)%W,y=(i*53+7)%Math.max(1,hz-4);c.fillStyle=i%4?"#5FD98C":"#E9FFD0";c.fillRect(x,y,1,1)}}
function rect(c,x,y,w,h){g.fillStyle=c;g.fillRect(Math.round(x),Math.round(y),w,h)}
const zig=j=>{const k=((j+90)%24);return Math.round((k<12?k:24-k)-6)};
function half(side,dx,dy){const x=bx+dx,y=by-BH+dy,A=APPS[cur],hw=BW/2;g.save();g.beginPath();
 if(side==="l"){for(let j=-9;j<70;j++)g.rect(x-6,y+j,hw+6+zig(j),1)}else{for(let j=-9;j<70;j++)g.rect(x+hw+zig(j),y+j,hw+6-zig(j),1)}g.clip();
 rect("#0D1A12",x-1,y-1,BW+2,BH+2);rect(T.wall,x+1,y+1,BW-2,BH-2);rect(A.sign,x+1,y+1,BW-2,9);["#FF6B57","#FFD35C","#7BE495"].forEach((c,i)=>rect(c,x+5+i*6,y+4,3,3));rect("#FFFFFF",x+28,y+4,52,3);
 for(let i=0;i<11;i++){rect(i%2?"#FBF6EA":"#E5402A",x+2+i*8,y+14,8,7);rect("#0D1A12",x+2+i*8,y+21,8,1)}rect("#0D1A12",x+1,y+13,BW-2,1);
 rect("#0D1A12",x+33,y+32,26,34);rect(A.sign,x+35,y+34,22,32);rect("#0D1A12",x+45,y+34,2,32);rect("#FFD35C",x+42,y+49,2,3);rect("#FFD35C",x+48,y+49,2,3);
 [8,66].forEach(a=>{rect("#0D1A12",x+a,y+30,18,16);rect(T.win,x+a+2,y+32,14,12);rect("#FFFFFF",x+a+3,y+33,4,3)});
 rect(T.wall2,x+6,y+53,22,2);rect(T.wall2,x+64,y+53,22,2);rect(T.wall2,x+6,y+58,16,2);rect(T.wall2,x+64,y+58,16,2);g.restore()}
function draw(){if(!W)return;g.clearRect(0,0,W,H);g.drawImage(bg,0,0);
 if(T.mode!=="center")for(let y=hz+3;y<H;y+=6)rect(T.line,Math.round(bx*.68)+8,y,1,3);
 const s=shake>0?((performance.now()/40|0)%2?1:-1):0;rect(T.shade,bx-3,by-1,BW+10,4);
 if(state==="bad"){rect("#0D1A12",bx+BW/2-9,by-BH+8,18,BH-8);half("l",-6+s,1);half("r",6+s,2)}else{half("l",s,0);half("r",s,0);if(state==="ok2"){[[0,10],[-3,26],[2,44]].forEach(([a,b])=>{const x=bx+BW/2+a-8,y=by-BH+b;rect("#0D1A12",x-1,y-1,18,6);rect("#7BE495",x,y,16,4);rect("#0D1A12",x+2,y+1,1,1);rect("#0D1A12",x+13,y+1,1,1)})}}
 const L=users.filter(u=>!u.in).map(u=>({y:u.y+10,d:()=>spr(g,U[u.mv?(performance.now()/90+u.p|0)%2:0],u.x,u.y,u.c,u.tx<u.x-1)}));
 L.push({y:knight.y+2,d:()=>{const kb=knight.mv?(performance.now()/110|0)%2:0,x=knight.x|0,y=(knight.y-20-kb)|0;spr(g,KNIGHT,x,y,PAL,!knight.f);const up=swing&&(performance.now()/130|0)%2;const hx=x-3;rect("#8A5A2B",hx,up?y+3:y+9,2,11);rect("#0D1A12",hx-3,up?y:y+6,8,5);rect("#D5DED8",hx-2,up?y+1:y+7,6,3)}});
 L.sort((a,b)=>a.y-b.y).forEach(o=>o.d());puffs.forEach(p=>rect(p.c,p.x,p.y,p.s,p.s))}
function tick(n){raf=0;const dt=Math.min(.05,(n-last)/1000);last=n;let m=0;for(const u of users){const dx=u.tx-u.x,dy=u.ty-u.y,d=Math.hypot(dx,dy),st=u.v*dt*(u.f||1);u.mv=d>1;if(d<=st){u.x=u.tx;u.y=u.ty}else{u.x+=dx/d*st;u.y+=dy/d*st;m++}}
 const kd=knight.tx-knight.x;knight.mv=Math.abs(kd)>1;if(knight.mv){knight.x+=Math.sign(kd)*Math.min(Math.abs(kd),55*dt);m++}shake=Math.max(0,shake-dt);puffs=puffs.filter(p=>(p.x+=p.vx*dt,p.y+=p.vy*dt,p.vy+=60*dt,(p.t-=dt)>0));draw();if(m||shake||puffs.length||swing||busy)kick()}
function kick(){if(!raf){last=last&&performance.now()-last<100?last:performance.now();raf=requestAnimationFrame(tick)}}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function say(t,c){tag.textContent=t;tag.className="tag "+(c||"")}
function smash(){state="bad";shake=.7;for(let i=0;i<46;i++)puffs.push({x:bx+BW/2+(i%9-4)*4,y:by-BH/2+(i%7-3)*6,vx:(i*53%120)-60,vy:-20-(i*31%70),s:1+i%3,t:.5+i%5*.15,c:["#E5402A","#FBF6EA","#FFD35C","#0D1A12"][i%4]})}
function mass(){if(T.mode==="center"){users.forEach((u,i)=>{const L=i%2===0,k=i>>1,c=k%6,r=k/6|0;u.f=2.3;u.tx=L?bx+BW/2-6-c*8-(r%2)*3:bx+BW/2+c*8+(r%2)*3;u.ty=by-15+r*Math.max(2,(low-by+5)/4)});return}users.forEach((u,i)=>{const c=i%9,r=i/9|0;u.f=2.3;u.tx=bx-34+c*9+(r%2)*4;u.ty=by-15+r*Math.max(2,(low-by+5)/5)})}
function queue(){if(T.mode==="center"){users.forEach((u,i)=>{u.f=1.9;if(!i){u.tx=bx+BW/2-3;u.ty=by-9;return}const L=i%2===0,k=(i-1)>>1,c=k%9,r=k/9|0,s=Math.min(9,(bx-9)/9);u.tx=L?bx-9-c*s:bx+BW+3+c*s;u.ty=by-13+r*Math.max(5,(low-by+3)/2)});return}users.forEach((u,i)=>{const k=i-1,c=k%18,r=k/18|0;u.f=1.9;if(!i){u.tx=bx+BW/2-3;u.ty=by-9}else{u.tx=bx-4-c*Math.min(9,(bx-8)/18);u.ty=by-14+r*Math.max(5,(low-by+4)/2)}})}
function back(){users.forEach(u=>{u.f=1.7;u.tx=u.hx;u.ty=u.hy})}
function btn(){document.querySelectorAll(".hfoot button").forEach((b,k)=>b.setAttribute("aria-pressed",k===cur))}
function still(i,st){cur=i;btn();state=st==="bad"?"bad":"ok2";st==="bad"?mass():queue();users.forEach((u,k)=>{u.x=u.tx;u.y=u.ty;u.mv=false;u.in=st!=="bad"&&!k});say(st==="bad"?APPS[i].bad:APPS[i].ok,st==="bad"?"bad":"ok");place();draw()}
async function one(i,my,name){const off=()=>my!==gen;cur=i;btn();state="ok";swing=0;knight.tx=Math.min(W-18,bx+BW+4);knight.f=false;users.forEach(u=>u.in=false);back();say(name||APPS[i].n);busy=1;kick();await wait(1900);if(off())return;
 mass();kick();await wait(1150);if(off())return;smash();say(APPS[i].bad,"bad");kick();await wait(2600);if(off())return;
 back();knight.tx=bx+BW/2+8;kick();await wait(1500);if(off())return;swing=1;kick();await wait(1300);if(off())return;swing=0;state="ok2";say("patched");knight.tx=Math.min(W-18,bx+BW+4);await wait(1200);if(off())return;
 queue();kick();await wait(2500);if(off())return;users[0].in=true;say(APPS[i].ok,"ok");await wait(1400);if(!off()){busy=0}}
async function all(){const my=++gen;for(let i=0;i<3;i++){await one(i,my);if(my!==gen)return;if(i<2)await wait(1200);if(my!==gen)return}}
function feet(){document.querySelectorAll(".hfoot button").forEach((b,i)=>b.onclick=()=>reduced?still(i,"bad"):one(i,++gen))}feet();
const SIGNS=["#2B59C3","#7A4BC2","#D9772B"];function demos(D){if(!D||D.length<3)return;D.forEach((x,i)=>APPS[i]={n:x.id,sign:SIGNS[i],bad:x.demo.bad,ok:x.demo.ok});const f=document.querySelector(".hfoot");f.innerHTML=D.map((x,i)=>`<button data-i="${i}">${x.id.replace(/[<>&"]/g,"")}</button>`).join("");feet()}
new ResizeObserver(size).observe($("scene"));
let booted=false;function boot(){if(booted)return;booted=true;Promise.all([document.fonts.ready,window.__demos]).then(([,D])=>{demos(D);size();const q=new URLSearchParams(location.search).get("state");q||reduced?still(0,q||"bad"):all()})}
/** Small still scenes for the page headers, drawn with the same parts as the home scene. */
function vignette(c,kind){const keep=[g,bx,by,cur,state,shake];g=c.getContext("2d");shake=0;const shop=(x,app,st)=>{bx=x;by=76;cur=app;state=st;if(st==="bad"){rect("#0D1A12",bx+BW/2-9,by-BH+8,18,BH-8);half("l",-5,1);half("r",5,2)}else{half("l",0,0);half("r",0,0);if(st==="ok2")[[0,10],[-3,26],[2,44]].forEach(([a,b])=>{const px=bx+BW/2+a-8,y=by-BH+b;rect("#0D1A12",px-1,y-1,18,6);rect("#7BE495",px,y,16,4)})}};
 const mob=(x,n,cols,sy,dx)=>{for(let i=0;i<n;i++)spr(g,U[i%2],x+i%cols*dx+(i/cols|0)%2*3,sy+(i/cols|0)*5,kit(i))},kn=(x,up)=>{spr(g,KNIGHT,x,57,PAL,false);rect("#8A5A2B",x+18,up?58:64,2,12);rect("#0D1A12",x+15,up?54:61,8,5);rect("#D5DED8",x+16,up?55:62,6,3)};
 const D={problem:[150,()=>{shop(50,2,"bad");mob(18,27,9,61,8)}],how:[126,()=>{shop(30,0,"ok2");kn(6,true)}],proof:[190,()=>{shop(94,1,"ok2");mob(2,10,10,67,9)}],safety:[212,()=>{shop(4,0,"ok");shop(114,0,"bad");mob(104,16,8,66,8)}]}[kind];
 c.width=D[0];c.height=82;D[1]();[g,bx,by,cur,state,shake]=keep}
