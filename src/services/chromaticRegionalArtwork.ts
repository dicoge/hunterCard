/** Number-only evidence for heavily reflective cards: top-half chromaticity and
 * luminance-gradient consensus. No card/printing is automatically committed.
 * Used only after full artwork and the existing regional matcher abstain. */
import { artworkGrid, type Artwork, type Grid } from './robustArtwork';
const regions = [
  {x0:0,x1:12,y0:0,y1:8,kind:'color',max:.54,gap:.10},
  {x0:1,x1:11,y0:1,y1:7,kind:'gradient',max:.40,gap:.11},
  {x0:1,x1:7,y0:1,y1:7,kind:'color',max:.38,gap:.14},
  {x0:6,x1:11,y0:1,y1:7,kind:'color',max:.41,gap:.10},
  {x0:0,x1:12,y0:3,y1:8,kind:'gradient',max:.39,gap:.10},
] as const;
type Region=typeof regions[number];
export type ChromaticReference={number:string;vectors:Float32Array[]};

function standardize(a:Float32Array):Float32Array|null{
  const mean=a.reduce((s,v)=>s+v,0)/a.length;
  const sd=Math.sqrt(a.reduce((s,v)=>s+(v-mean)**2,0)/a.length);
  // Reject achromatic/flat texture queries rather than amplifying sensor noise.
  if(sd<.012)return null;
  return Float32Array.from(a,v=>(v-mean)/Math.max(sd,.025));
}
function regionVector(g:Grid,r:Region):Float32Array|null{
  const w=r.x1-r.x0,h=r.y1-r.y0,n=w*h;
  const lum=new Float32Array(n),red=new Float32Array(n),blue=new Float32Array(n);
  let k=0;
  for(let y=r.y0;y<r.y1;y++)for(let x=r.x0;x<r.x1;x++){
    const i=(y*12+x)*3;
    const v=g[i]*.299+g[i+1]*.587+g[i+2]*.114;
    lum[k]=v;red[k]=g[i]-v;blue[k]=g[i+2]-v;k++;
  }
  const out=new Float32Array(n*2);
  if(r.kind==='color'){
    const a=standardize(red),b=standardize(blue);
    if(!a||!b)return null;
    for(let i=0;i<n;i++){out[2*i]=a[i];out[2*i+1]=b[i];}
  }else{
    const a=standardize(lum);if(!a)return null;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const i=y*w+x;
      out[2*i]=x+1<w?a[i+1]-a[i]:0;
      out[2*i+1]=y+1<h?a[i+w]-a[i]:0;
    }
  }
  return out;
}
export function chromaticReference(number:string,grid:Grid):ChromaticReference|null{
  const vectors=regions.map(r=>regionVector(grid,r));
  return vectors.every(Boolean)?{number,vectors:vectors as Float32Array[]}:null;
}
function distance(a:Float32Array,b:Float32Array):number{
  if(a.length!==b.length)return Infinity;
  let sum=0;for(let i=0;i<a.length;i++)sum+=Math.abs(a[i]-b[i]);return sum/a.length;
}
function orientedNumber(a:Artwork,refs:ChromaticReference[],inverted:boolean):string|null{
  // Same limited crop/orientation alternatives as the existing region matcher.
  // Spatial color-opponent and directional-edge evidence must agree in all
  // independently ranked regions, each beating every other card number.
  const query:Float32Array[][]=regions.map(()=>[]);
  for(const trim of [0,.025,.05,.075]){
    const g=artworkGrid(a,trim,inverted);if(!g)continue;
    regions.forEach((r,i)=>{const v=regionVector(g,r);if(v)query[i].push(v);});
  }
  let winner:string|null=null;
  let strict=0,strictColor=0,strictGradient=0;
  for(let i=0;i<regions.length;i++){
    if(!query[i].length)return null;
    const byNumber=new Map<string,number>();
    for(const ref of refs){
      let d=Infinity;for(const v of query[i])d=Math.min(d,distance(v,ref.vectors[i]));
      if(d<(byNumber.get(ref.number)??Infinity))byNumber.set(ref.number,d);
    }
    const sorted=[...byNumber].sort((a,b)=>a[1]-b[1]);
    if(sorted.length<2)return null;
    const [[number,best],[,next]]=sorted;
    const region=regions[i],margin=next-best;
    // One strongly reflected area can narrowly miss its margin or absolute
    // distance even when independently ranked regions unanimously identify the
    // same number. Permit at most two marginal regions, each still bounded;
    // do not relax unanimity, and require both colour and edge corroboration.
    // The caller still needs independent preview geometry and shows a neutral
    // candidate, never an exact printing, price, or automatic addition.
    if(best>region.max+.035||margin<Math.max(.06,region.gap-.04)||(winner!==null&&winner!==number))return null;
    if((best<=region.max&&margin>=region.gap)||(best<=region.max+.02&&margin>=region.gap+.06)){
      strict++;
      if(region.kind==='color')strictColor++;else strictGradient++;
    }
    winner=number;
  }
  return strict>=3&&strictColor>0&&strictGradient>0?winner:null;
}

/** Once independent gallery-wide number evidence exists, compare all publisher
 * sibling artworks, not thumbnails. An unanimous, well-separated upper-art
 * recommendation may be previewed for explicit confirmation (not committed).
 * Same-art reprints and missing references cannot be distinguished. */
export function chromaticPrintingSuggestion(a:Artwork,refs:ChromaticReference[]):string|null{
  if(refs.length<2||new Set(refs.map(r=>r.number)).size!==refs.length)return null;
  function oriented(inverted:boolean):string|null{
    const query:Float32Array[][]=regions.map(()=>[]);
    for(const trim of [0,.025,.05,.075]){
      const grid=artworkGrid(a,trim,inverted);if(!grid)continue;
      regions.forEach((r,i)=>{const v=regionVector(grid,r);if(v)query[i].push(v);});
    }
    let winner:string|null=null,strong=0,color=0,gradient=0;
    for(let i=0;i<regions.length;i++){
      if(!query[i].length)return null;
      const ranks=refs.map(r=>({id:r.number,d:Math.min(...query[i].map(v=>distance(v,r.vectors[i])))})).sort((a,b)=>a.d-b.d);
      const [best,next]=ranks,r=regions[i],gap=next.d-best.d;
      if(best.d>r.max+.30||gap<.15||(winner!==null&&winner!==best.id))return null;
      if(best.d<=r.max+.15&&gap>=.20){strong++;if(r.kind==='color')color++;else gradient++;}
      winner=best.id;
    }
    // Deep color agreement and directional shape evidence are both necessary;
    // strongly different sibling art can remain distinguishable under glare.
    return strong>=3&&color>=2&&(gradient>0||color===3)?winner:null;
  }
  const upright=oriented(false),inverted=oriented(true);
  return upright&&inverted&&upright!==inverted?null:upright??inverted;
}

export function chromaticNumber(a:Artwork,refs:ChromaticReference[]):string|null{
 const upright=orientedNumber(a,refs,false),inverted=orientedNumber(a,refs,true);
 return upright&&inverted&&upright!==inverted?null:upright??inverted;
}

/** A recovered outline is quantized to a 48×64 probe. Its still can retain
 * slightly more background on one edge than another. Try only 1% and 2%
 * single-edge trims, keeping the SAME global five-region thresholds. Both
 * trims of one edge must agree and ANY other non-null result must agree too.
 * This is explicit preview evidence, not an automatic card addition. */
export function recoverAlignedArtwork(a:Artwork,refs:ChromaticReference[]):{number:string;art:Artwork}|null{
  const {width:w,height:h,pixels:p}=a;
  if(w<75||h<100||p.length!==w*h*4)return null;
  let winner:string|null=null,corroborated:Artwork|null=null;
  for(const edge of ['top','bottom','left','right'] as const){
    let prior:string|null=null;
    for(const fraction of [.01,.02]){
      const dx=Math.round(w*fraction),dy=Math.round(h*fraction);
      const x0=edge==='left'?dx:0,y0=edge==='top'?dy:0;
      const cw=w-x0-(edge==='right'?dx:0),ch=h-y0-(edge==='bottom'?dy:0);
      if(cw/ch<.67||cw/ch>.79){prior=null;continue;}
      const pixels=new Uint8ClampedArray(cw*ch*4);
      for(let y=0;y<ch;y++)pixels.set(p.subarray(((y+y0)*w+x0)*4,((y+y0)*w+x0+cw)*4),y*cw*4);
      const art={width:cw,height:ch,pixels},number=chromaticNumber(art,refs);
      if(number){
        if(winner&&winner!==number)return null;
        winner=number;
        if(prior===number)corroborated??=art;
      }
      prior=number;
    }
  }
  return winner&&corroborated?{number:winner,art:corroborated}:null;
}

/** Source-preview box mapped into the captured photo's normalized coordinates.
 * Reject tiny, clipped, non-portrait or almost-whole crops. The original photo
 * remains untouched for OCR and any manual upload. */
export type ArtworkBounds={x:number;y:number;width:number;height:number};
export function cropValidatedArtwork(a:Artwork,b:ArtworkBounds):Artwork|null{
  const {width:w,height:h,pixels:p}=a;
  if(![b.x,b.y,b.width,b.height].every(Number.isFinite)||b.x<0||b.y<0||b.width<=0||b.height<=0||b.x+b.width>1.001||b.y+b.height>1.001)return null;
  const x0=Math.max(0,Math.round(b.x*w)),y0=Math.max(0,Math.round(b.y*h));
  const x1=Math.min(w,Math.round((b.x+b.width)*w)),y1=Math.min(h,Math.round((b.y+b.height)*h));
  const cw=x1-x0,ch=y1-y0,coverage=cw*ch/(w*h);
  if(cw<24||ch<32||cw/ch<.67||cw/ch>.79||coverage<.40||coverage>.96)return null;
  const pixels=new Uint8ClampedArray(cw*ch*4);
  for(let y=0;y<ch;y++)pixels.set(p.subarray(((y0+y)*w+x0)*4,((y0+y)*w+x1)*4),y*cw*4);
  return {width:cw,height:ch,pixels};
}
