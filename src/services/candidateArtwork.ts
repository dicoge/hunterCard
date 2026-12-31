/** Compare only the offered options, never the whole catalogue. Scores are
 * distances, not probabilities or authority to add an item. */
import type { Artwork } from './robustArtwork';
import type { ScanPresentation } from './scanPresentation';
import { LOCAL_ART_EVIDENCE } from './localScan';

const W=12,H=16,N=W*H;
function signature(rgb:Float32Array) {
  const v=new Float32Array(3*N);
  for(let j=0;j<N;j++){
    const k=3*j, y=.299*rgb[k]+.587*rgb[k+1]+.114*rgb[k+2];
    v[j]=y;v[N+j]=rgb[k]-y;v[2*N+j]=rgb[k+2]-y;
  }
  for(let c=0;c<3;c++){
    const k=c*N;
    let m=0,s=0;
    for(let i=k;i<k+N;i++)m+=v[i];
    m/=N;
    for(let i=k;i<k+N;i++)s+=(v[i]-m)**2;
    const sd=Math.sqrt(s/N);
    if(c===0 && sd<.035)return null;
    const scale=(c===0?1:.55)/Math.max(sd,c===0 ? .055 : .03);
    for(let i=k;i<k+N;i++)v[i]=Math.max(-2,Math.min(2,(v[i]-m)*scale));
  }
  return v;
}
function difference(a:Float32Array,b:Float32Array){
  let d=0;
  for(let j=0;j<a.length;j++)d+=Math.min(1.4,Math.abs(a[j]-b[j]));
  return d/a.length;
}

// Pool the frozen pixels once. Compare translated and scaled windows so a
// sleeve or a few cm of background don't decide the printing.
function align(image:Artwork){
  const {width:w,height:h,pixels}=image;
  if(w<48||h<64||pixels.length!==4*w*h)return null;
  const stride=(w+1)*3, integral=new Float32Array(stride*(h+1));
  for(let y=1;y<=h;y++)for(let x=1;x<=w;x++){
    const k=4*((y-1)*w+x-1),j=y*stride+3*x;
    for(let c=0;c<3;c++)integral[j+c]=pixels[k+c]/255+integral[j+c-3]+integral[j+c-stride]-integral[j+c-3-stride];
  }
  const grid=new Float32Array(N*3);
  return (sx:number,sy:number,dx:number,dy:number,flip:boolean)=>{
    const left=.5-.46*sx+dx,top=.5-.46*sy+dy;
    if(left<0||top<0||left+.92*sx>1||top+.92*sy>1)return null;
    for(let y=0;y<H;y++)for(let x=0;x<W;x++){
      const l=Math.round(w*(left+.92*sx*x/W)),r=Math.round(w*(left+.92*sx*(x+1)/W));
      const t=Math.round(h*(top+.92*sy*y/H)),b=Math.round(h*(top+.92*sy*(y+1)/H));
      const k=3*(flip?N-1-y*W-x:y*W+x);
      for(let c=0;c<3;c++)grid[k+c]=(integral[b*stride+3*r+c]-integral[b*stride+3*l+c]-integral[t*stride+3*r+c]+integral[t*stride+3*l+c])/((r-l)*(b-t));
    }
    return signature(grid);
  };
}
export function rankPrintImages(image:Artwork,refs:{url:string;grid:Float32Array}[]){
  if(refs.length<2||refs.length>48)return [];
  const query=align(image);
  if(!query)return [];
  const scores=refs.map(({url,grid})=>({url,v:signature(grid),d:Infinity}));
  const compare=(sx:number,sy:number,dx:number,dy:number,flip:boolean)=>{
    const v=query(sx,sy,dx,dy,flip);if(!v)return;
    for(const r of scores)if(r.v)r.d=Math.min(r.d,difference(v,r.v));
  };
  for(const flip of [false,true])for(const s of [.66,.72,.78,.84,.90,.96,1,1.06]){
    for(const dx of [-.05,0,.05])for(const dy of [-.05,0,.05]){
      compare(s,s,dx,dy,flip);
      if(s<.99)compare(s+.06,s,dx,dy,flip);
    }
  }
  return scores.filter(r=>r.v&&Number.isFinite(r.d)).sort((a,b)=>a.d-b.d);
}

// The original best result, consent, charge and commit paths stay intact.
// Keep the original list (including the top card) under "correct".
export function previewClosest(
  original:ScanPresentation, image:Artwork,
  references:(options:{card:{cardNumber:string;imageUrl:string}}[])=>{url:string;grid:Float32Array}[],
):ScanPresentation{
  if(original.kind==='best')return original;
  const options=original.kind==='identity'?original.printings:original.suggestions;
  if(options.length<2)return original;
  // A partial index can exclude the true printing and make a lookalike
  // the apparent winner. Require one usable grid per distinct offered art.
  const refs=references(options);
  const wanted=new Map<string,string>();
  for(const {card} of options){
    const url=card.imageUrl, number=card.cardNumber?.toLowerCase();
    if(!url||!number||(wanted.has(url)&&wanted.get(url)!==number))return original;
    wanted.set(url,number);
  }
  if(refs.length!==wanted.size||refs.some(({url,grid})=>
    !wanted.delete(url)||grid.length!==3*N||!grid.every(Number.isFinite)))return original;
  const ranked=rankPrintImages(image,refs);
  if(ranked.length!==refs.length)return original;
  const [top,next]=ranked;
  // A blank or unrelated photo, or two indistinguishable illustrations,
  // must not turn catalogue order into a recommendation.
  if(!top?.v||!next?.v||top.d>.465||next.d-top.d<.003)return original;
  // Two near-identical variants need a legible footer (existing matcher).
  // In a larger group, prefer the closest only with actual separation.
  const closeTwin=ranked.slice(1).some(r=>r.v && difference(top.v!,r.v)<.055);
  if(closeTwin && (ranked.length===2 || next.d-top.d<.04*top.d))return original;
  const sorted=ranked.flatMap(r=>options.filter(c=>c.card.imageUrl===r.url));
  const unique=sorted.filter(c=>c.card.imageUrl===top.url);
  if(unique.length!==1)return original;
  const lead=unique[0];
  const alternatives=[{...lead,evidence:[LOCAL_ART_EVIDENCE]},...sorted.slice(1)];
  return {kind:'best',card:lead.card,source:original.source,suggested:true,rankedPreview:true,
    evidence:[LOCAL_ART_EVIDENCE],alternatives};
}
