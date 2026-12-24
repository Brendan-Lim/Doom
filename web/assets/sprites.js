/* Doom pixel sprites · original */
const PAL={K:"#0D1A12",S:"#D5DED8",D:"#85958C",V:"#3DFF8A",R:"#E5402A",G:"#2F9E58",B:"#8A5A2B",H:"#3B4640"};
const KNIGHT=["......RRR.........",".....RRRRR........","....RRKKKKKK......","...RRKSSSSSSK.....","...RKSSSSSSSSK....","....KSSSSSSSSK....","....KSKKKKKKKK....","....KSKVVVVVVK....","....KSKKKKKKKK....","....KSSSDDSSSK....","....KDSSDDSSDK....",".....KDSSSSDK.....","....KKKKKKKKKK....","...KGGGSSSSGGGK...","..KSKGGGSSGGGKSK..","..KSKGGGGGGGGKSK..","...KKGGGGGGGGKK...","....KDDKKKKDDK....","....KDDK..KDDK....","....KKKK..KKKK...."];
const U=[["..hhh..",".hhhhh.",".hfffh.","..fff..",".ccccc.","f.ccc.f","..ccc..","..lll..",".ll.ll.",".k...k."],["..hhh..",".hhhhh.",".hfffh.","..fff..",".ccccc.",".fcccf.","..ccc..","..lll..","..l.l..","..k.k.."]];
const SK=["#F2C9A0","#C98F62","#8A5738","#E3AE82"],HR=["#23180F","#6B3E1E","#D9A441","#101820","#7A2B1D"],CL=["#FFD35C","#F26B4E","#7CC4F2","#F7F2E6","#E58BC0","#B79BF0"];
function spr(c,m,x,y,pal,flip){x|=0;y|=0;for(let j=0;j<m.length;j++)for(let i=0;i<m[j].length;i++){const p=m[j][flip?m[j].length-1-i:i];if(p!=="."){c.fillStyle=pal[p];c.fillRect(x+i,y+j,1,1)}}}

const kit=i=>({h:HR[i*7%5],f:SK[i*3%4],c:CL[i*5%6],l:"#3D5F86",k:"#0D1A12"}),DIM={h:"#0D4527",f:"#0D4527",c:"#0D4527",l:"#0D4527",k:"#0D4527"};
/** One small person per request or record. lit = how many got through. */
function people(cv,n,cols,lit){const rows=Math.ceil(n/cols);cv.width=cols*9-2;cv.height=rows*12-2;const c=cv.getContext("2d");for(let i=0;i<n;i++)spr(c,U[0],(i%cols)*9,(i/cols|0)*12,i<lit?kit(i):DIM)}
document.querySelectorAll("canvas[data-people]").forEach(c=>{const [n,cols,lit]=c.dataset.people.split(",").map(Number);people(c,n,cols,lit)});

const LOST={h:"#FF5A45",f:"#FF8B7A",c:"#FF5A45",l:"#D42F18",k:"#7A1A0C"};
/** A crowd from a run's record: y got through (in colour), x was accepted but lost (red), . was turned away (dark). */
function crowdPicture(cv,sq){const cols=sq.length>=64?10:sq.length>18?9:Math.max(3,Math.ceil(sq.length/2)),rows=Math.ceil(sq.length/cols);cv.width=cols*9-2;cv.height=rows*12-2;const c=cv.getContext("2d");[...sq].forEach((k,i)=>spr(c,U[0],(i%cols)*9,(i/cols|0)*12,k==="y"?kit(i):k==="x"?LOST:DIM));cv.dataset.people=""}
window.crowdPicture=crowdPicture;
