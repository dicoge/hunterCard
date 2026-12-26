/** Conservative regional luminance matching for cards obscured by foil glare.
 * Three overlapping art regions must independently agree on the NUMBER, with
 * clear margins over a different number. It never identifies a printing.
 * This runs only after the whole-image matcher has no usable candidate.
 */
import { artworkGrid, type Artwork, type Grid } from './robustArtwork';
import { findWebCardBoundary } from '../utils/webCardBoundary';
const regions = [
  {x0:1,x1:11,y0:1,y1:8,max:.49,gap:.085},
  {x0:1,x1:11,y0:1,y1:9,max:.54,gap:.085},
  {x0:0,x1:12,y0:0,y1:9,max:.57,gap:.07},
] as const;
type Region=typeof regions[number];
export type RegionalReference={number:string;vectors:Float32Array[]};
function normalize(values:Float32Array):Float32Array|null{
  let mean=0;for(const v of values)mean+=v;mean/=values.length;
  let variance=0;for(const v of values)variance+=(v-mean)**2;
  const sd=Math.sqrt(variance/values.length);if(sd<.025)return null;
  return Float32Array.from(values,v=>Math.max(-2.5,Math.min(2.5,(v-mean)/Math.max(.035,sd))));
}
function regionVector(g:Grid,r:Region):Float32Array|null{
  const v=new Float32Array((r.x1-r.x0)*(r.y1-r.y0));let k=0;
  for(let y=r.y0;y<r.y1;y++)for(let x=r.x0;x<r.x1;x++){
    const i=(y*12+x)*3;v[k++]=g[i]*.299+g[i+1]*.587+g[i+2]*.114;
  }
  return normalize(v);
}
export function regionalReference(number:string,grid:Grid):RegionalReference|null{
  const vectors=regions.map(r=>regionVector(grid,r));return vectors.every(Boolean)?{number,vectors:vectors as Float32Array[]}:null;
}
function distance(a:Float32Array,b:Float32Array,r:Region):number{
  if(a.length!==b.length)return Infinity;const w=r.x1-r.x0,h=r.y1-r.y0;let l=0,gx=0,gy=0;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=y*w+x;l+=Math.abs(a[i]-b[i]);
    if(x+1<w)gx+=Math.abs((a[i+1]-a[i])-(b[i+1]-b[i]));
    if(y+1<h)gy+=Math.abs((a[i+w]-a[i])-(b[i+w]-b[i]));
  }
  return .7*l/(w*h)+.15*gx/((w-1)*h)+.15*gy/(w*(h-1));
}
/** Optionally recover a card inside a padded viewfinder, never force-crop.
 * The same closed-card geometry used by automatic capture supplies the box;
 * reject a box whose source-space ratio or coverage is implausible.
 */
export function refineArtwork(a:Artwork):Artwork|null{
  const {width:w,height:h,pixels:p}=a;if(w<48||h<64||p.length!==w*h*4)return null;
  const lum=new Float32Array(48*64);
  for(let y=0;y<64;y++)for(let x=0;x<48;x++){
    const xa=Math.floor(x*w/48),xb=Math.min(w,Math.max(xa+1,Math.ceil((x+1)*w/48)));
    const ya=Math.floor(y*h/64),yb=Math.min(h,Math.max(ya+1,Math.ceil((y+1)*h/64)));let sum=0,n=0;
    for(let yy=ya;yy<yb;yy++)for(let xx=xa;xx<xb;xx++){const i=(yy*w+xx)*4;sum+=(p[i]*.299+p[i+1]*.587+p[i+2]*.114)/255;n++}
    lum[y*48+x]=sum/Math.max(1,n);
  }
  const b=findWebCardBoundary(lum);if(!b)return null;
  const x0=Math.max(0,Math.round(b.x*w/48)),y0=Math.max(0,Math.round(b.y*h/64));
  const x1=Math.min(w,Math.round((b.x+b.width)*w/48)),y1=Math.min(h,Math.round((b.y+b.height)*h/64));
  const cw=x1-x0,ch=y1-y0,coverage=cw*ch/(w*h);
  if(cw<24||ch<32||cw/ch<.67||cw/ch>.79||coverage<.40||coverage>.94)return null;
  const cropped=new Uint8ClampedArray(cw*ch*4);
  for(let y=0;y<ch;y++)cropped.set(p.subarray(((y0+y)*w+x0)*4,((y0+y)*w+x1)*4),y*cw*4);
  return {width:cw,height:ch,pixels:cropped};
}
export function regionalNumber(a:Artwork,refs:RegionalReference[]):string|null{
  const variants=[a];const crop=refineArtwork(a);if(crop)variants.push(crop);
  const qs:Float32Array[][]=regions.map(()=>[]);
  for(const variant of variants)for(const inverted of [false,true])for(const trim of [0,.025,.05,.075]){
    const grid=artworkGrid(variant,trim,inverted);if(!grid)continue;
    regions.forEach((r,i)=>{const v=regionVector(grid,r);if(v)qs[i].push(v)});
  }
  let winner:string|null=null;
  for(let i=0;i<regions.length;i++){
    if(!qs[i].length)return null;const byNumber=new Map<string,number>();
    for(const ref of refs){
      let d=Infinity;for(const q of qs[i])d=Math.min(d,distance(ref.vectors[i],q,regions[i]));
      if(d<(byNumber.get(ref.number)??Infinity))byNumber.set(ref.number,d);
    }
    const sorted=[...byNumber].sort((a,b)=>a[1]-b[1]);if(sorted.length<2)return null;
    const [[number,best],[,next]]=sorted;
    if(best>=regions[i].max||next-best<=regions[i].gap||(winner!==null&&winner!==number))return null;
    winner=number;
  }
  return winner;
}
