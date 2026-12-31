/** Upper-illustration comparison with bounded crop alignment. A card's footer,
 * foil glare, or text box can dominate whole-card luminance. Compare normalized
 * upper-art colour and shape against the entire existing catalogue instead.
 * Distances are not probabilities; never infer price or commit a printing. */
import type { Artwork, Grid } from './robustArtwork';
const W=10,H=7,N=W*H,D=N*4;
export type UpperReference={number:string;id:string;vector:Float32Array};
function vector(g:Float32Array):Float32Array|null{
 const l=new Float32Array(N),c=new Float32Array(N*3);let lm=0;const cm=[0,0,0];
 for(let i=0;i<N;i++){const j=i*3,v=g[j]*.299+g[j+1]*.587+g[j+2]*.114;l[i]=v;lm+=v;for(let k=0;k<3;k++){const a=g[j+k]-v;c[j+k]=a;cm[k]+=a;}}
 lm/=N;for(let k=0;k<3;k++)cm[k]/=N;
 let ls=0;const cs=[0,0,0];for(let i=0;i<N;i++){ls+=(l[i]-lm)**2;for(let k=0;k<3;k++)cs[k]+=(c[i*3+k]-cm[k])**2;}
 ls=Math.sqrt(ls/N);for(let k=0;k<3;k++)cs[k]=Math.sqrt(cs[k]/N);
 if(ls<.035||Math.max(...cs)<.018)return null;
 const out=new Float32Array(D);for(let i=0;i<N;i++){out[i]=(l[i]-lm)/Math.max(ls,.045)*.6;for(let k=0;k<3;k++)out[N+i*3+k]=(c[i*3+k]-cm[k])/Math.max(cs[k],.025)*.4;}
 return out;
}
export function upperReference(number:string,id:string,g:Grid):UpperReference|null{
 if(g.length!==576)return null;const x=new Float32Array(N*3);let n=0;
 for(let y=1;y<8;y++)for(let c=1;c<11;c++){const i=(y*12+c)*3;x[n++]=g[i];x[n++]=g[i+1];x[n++]=g[i+2];}
 const v=vector(x);return v?{number,id,vector:v}:null;
}
// Downsample once to a bounded integral image, then every alignment is O(70)
// rather than rereading every camera pixel for every hypothesis.
function queries(a:Artwork,fast=false):Float32Array[]{
 const {width:w,height:h,pixels:p}=a;if(w<48||h<64||w/h<.67||w/h>.79||p.length!==w*h*4)return [];
 const sw=Math.min(w,240),sh=Math.min(h,336),stride=sw+1,integral=new Float32Array((sw+1)*(sh+1)*3);
 for(let y=1;y<=sh;y++)for(let x=1;x<=sw;x++){
  const iy=Math.min(h-1,Math.floor((y-.5)*h/sh)),ix=Math.min(w-1,Math.floor((x-.5)*w/sw)),k=(iy*w+ix)*4;
  const v=((y*stride+x)*3),above=v-stride*3,left=v-3,diag=above-3;
  for(let c=0;c<3;c++)integral[v+c]=p[k+c]/255+integral[above+c]+integral[left+c]-integral[diag+c];
 }
 const out:Float32Array[]=[];
 for(const inv of [false,true])for(const xs of [.9,1,1.1])for(const ys of [.76,.84,.92,1,1.08])for(const dx of (fast?[0]:[-.035,0,.035]))for(const dy of [-.035,0,.035]){
  const x0=(.04+.92/12)*xs+(.5-.5*xs)+dx,x1=(.04+.92*11/12)*xs+(.5-.5*xs)+dx;
  const y0=(.04+.92/16)*ys+dy,y1=(.04+.92*8/16)*ys+dy;
  if(x0<0||y0<0||x1>1||y1>1)continue;
  const g=new Float32Array(N*3);let k=0;
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){
   const xa=Math.round((x0+(x1-x0)*x/W)*sw),xb=Math.max(xa+1,Math.round((x0+(x1-x0)*(x+1)/W)*sw));
   const ya=Math.round((y0+(y1-y0)*y/H)*sh),yb=Math.max(ya+1,Math.round((y0+(y1-y0)*(y+1)/H)*sh));
   const xaa=inv?sw-xb:xa,xbb=inv?sw-xa:xb,yaa=inv?sh-yb:ya,ybb=inv?sh-ya:yb;
   const d=(xbb-xaa)*(ybb-yaa),i=(yaa*stride+xaa)*3,j=(yaa*stride+xbb)*3,m=(ybb*stride+xaa)*3,n=(ybb*stride+xbb)*3;
   for(let c=0;c<3;c++)g[k++]=(integral[n+c]-integral[m+c]-integral[j+c]+integral[i+c])/d;
  }
  const v=vector(g);if(v)out.push(v);
 }
 return out;
}
export type UpperMatch={number:string;officialArtUrls:string[];recommendedArtUrl?:string;distance:number;gap:number};
export function matchUpperArtwork(a:Artwork,refs:UpperReference[],fast=false):UpperMatch|null{
 const q=queries(a,fast);if(!q.length)return null;
 // Exact branch-and-bound: a partial sum of absolute differences is a
 // lower bound. Once two distinct numbers have exact distances, a later
 // reference cannot affect either winner if its lower bound reaches the
 // current second distance. No approximate nearest-neighbour index or
 // changed acceptance threshold. Equal distances preserve input order.
 type Scored={ref:UpperReference;d:number};
 const distance=(ref:UpperReference,limit=Infinity):number=>{
   let best=limit;
   const u=ref.vector;
   for(let j=0;j<q.length;j++){
     const v=q[j],stop=best*D;
     let sum=0;
     // D = 280, a multiple of eight. Absolute differences never decrease
     // the sum. Test the cutoff once per block without reordering additions.
     for(let i=0;i<D;i+=8){
       sum+=Math.abs(v[i+0]-u[i+0]);
       sum+=Math.abs(v[i+1]-u[i+1]);
       sum+=Math.abs(v[i+2]-u[i+2]);
       sum+=Math.abs(v[i+3]-u[i+3]);
       sum+=Math.abs(v[i+4]-u[i+4]);
       sum+=Math.abs(v[i+5]-u[i+5]);
       sum+=Math.abs(v[i+6]-u[i+6]);
       sum+=Math.abs(v[i+7]-u[i+7]);
       if(sum>=stop)break;
     }
     best=Math.min(best,sum/D);
   }
   return best;
 };
 let first:Scored|undefined,peer:Scored|undefined;
 for(const ref of refs){
   const bound=peer?.d??Infinity,d=distance(ref,bound);
   if(d>=bound)continue; // cannot replace an earlier equally close reference
   const here={ref,d};
   if(!first){first=here;continue;}
   if(ref.number===first.ref.number){if(d<first.d)first=here;continue;}
   if(d<first.d){peer=first;first=here;}
   else if(!peer||d<peer.d)peer=here;
 }
 // A single close template is insufficient. A strong absolute match AND a
 // wide separation against every other number are both required.
 if(!first||!peer||first.d>.225||peer.d-first.d<.095)return null;
 // Compute exact distances for every official sibling of the winning number
 // (not the bounded values above). This preserves URL order, the complete
 // gallery gate, and the original exact-print separation checks.
 const number=first.ref.number;
 const siblings=refs.filter(ref=>ref.number===number&&ref.id.startsWith('official:')).map(ref=>({ref,d:distance(ref)})).sort((a,b)=>a.d-b.d);
 const urls=siblings.map(x=>x.ref.id.slice(9));
 const rec=siblings.length>=2&&siblings[0].d<=.225&&siblings[1].d-siblings[0].d>=.105&&siblings[0].d<=first.d+.015?siblings[0].ref.id.slice(9):undefined;
 return{number:first.ref.number,officialArtUrls:urls,...(rec?{recommendedArtUrl:rec}:{}),distance:first.d,gap:peer.d-first.d};
}
