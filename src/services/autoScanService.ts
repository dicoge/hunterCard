/** Browser-only small, throttled frame probe. It proposes a capture, never identifies
 * a card. Sample source pixels corresponding to the visible overlay (cover-fit).
 * No OCR, full-sized frame readback or photo upload on the preview loop.
 */
import { findWebCardBoundary, type WebCardBox } from '../utils/webCardBoundary';
export interface FrameAnalysis {
  hasCard:boolean; isStable:boolean; confidence:number; brightness:number; edgeDensity:number;
  signature?: number[];
  sceneStable?:boolean;
  sceneSignature?:number[];
  box?: WebCardBox;
}
const W=48,H=64;
const STABILITY_FRAMES=3;
const STABILITY_WINDOW=5;
const buffers=new WeakMap<HTMLVideoElement,HTMLCanvasElement>();
let histories=new WeakMap<HTMLVideoElement,FrameAnalysis[]>();
let rawHistories=new WeakMap<HTMLVideoElement,number[][]>();
const artBuffers=new WeakMap<HTMLVideoElement,HTMLCanvasElement>();
const empty=():FrameAnalysis=>({hasCard:false,isStable:false,confidence:0,brightness:0,edgeDensity:0});
export function analyzeFrame(videoElement:HTMLVideoElement, source:{x:number;y:number;width:number;height:number}):FrameAnalysis {
  if (!source.width || !source.height) return empty();
  try {
    let buffer=buffers.get(videoElement);
    if (!buffer) { buffer=document.createElement('canvas');buffer.width=W;buffer.height=H;buffers.set(videoElement,buffer); }
    const ctx=buffer.getContext('2d',{willReadFrequently:true});
    if(!ctx) return empty();
    ctx.drawImage(videoElement,source.x,source.y,source.width,source.height,0,0,W,H);
    return analyzePixels(ctx.getImageData(0,0,W,H).data);
  } catch {return empty();}
}
export function analyzePixels(pixels:Uint8ClampedArray):FrameAnalysis {
  if(pixels.length!==W*H*4) return empty();
  const lum=new Float32Array(W*H);
  let sum=0,sq=0;
  for(let p=0;p<lum.length;p++){
    const k=p*4; const l=(pixels[k]*.299+pixels[k+1]*.587+pixels[k+2]*.114)/255;
    lum[p]=l;sum+=l;sq+=l*l;
  }
  const brightness=sum/lum.length;
  const deviation=Math.sqrt(Math.max(0,sq/lum.length-brightness*brightness));
  let edges=0;
  for(let y=1;y<H-1;y++)for(let x=1;x<W-1;x++){
    const p=y*W+x; if(Math.abs(lum[p-1]-lum[p+1])+Math.abs(lum[p-W]-lum[p+W])>.12)edges++;
  }
  const edgeDensity=edges/(W*H);
  // Broad texture/exposure test: foil/dark/light art must not require a narrow
  // brightness or edge-density interval. Confirmation remains a separate step.
  const box=brightness>.055&&brightness<.965&&deviation>.045&&edgeDensity>.035?findWebCardBoundary(lum):null;
  const hasCard=box!==null;
  function readSignature(rect:WebCardBox):number[]{
    const signature:number[]=[];
    for(let y=0;y<8;y++)for(let x=0;x<6;x++){
      let sum=0,n=0;
      const x0=Math.floor(rect.x+rect.width*x/6),x1=Math.min(W,Math.max(x0+1,Math.floor(rect.x+rect.width*(x+1)/6)));
      const y0=Math.floor(rect.y+rect.height*y/8),y1=Math.min(H,Math.max(y0+1,Math.floor(rect.y+rect.height*(y+1)/8)));
      for(let iy=y0;iy<y1;iy++)for(let ix=x0;ix<x1;ix++){sum+=lum[iy*W+ix];n++;}
      signature.push(sum/Math.max(1,n));
    }
    return signature;
  }
  const sceneSignature=readSignature({x:0,y:0,width:W,height:H});
  const signature=box?readSignature(box):sceneSignature;
  return {hasCard,isStable:false,confidence:hasCard?1:0,brightness,edgeDensity,signature,sceneSignature,box:box??undefined};
}
export function frameDistance(a?:number[],b?:number[]):number {
  if(!a||!b||a.length!==b.length||!a.length)return 1;
  return a.reduce((sum,v,i)=>sum+Math.abs(v-b[i]),0)/a.length;
}
/** Preview-only continuity under autofocus/auto-exposure. Require both real
 * card boundaries AND close spatial brightness structure; do not let arbitrary
 * texture trigger a scan. This measures continuity, not card identity. */
export function sameStableAppearance(a?:number[],b?:number[]):boolean {
  if(frameDistance(a,b)<.075)return true;
  if(!a||!b||a.length!==b.length||!a.length)return false;
  const mean=(v:number[])=>v.reduce((sum,x)=>sum+x,0)/v.length;
  const ma=mean(a),mb=mean(b);
  if(Math.abs(ma-mb)>.16)return false;
  const sa=Math.sqrt(mean(a.map(x=>(x-ma)**2)));
  const sb=Math.sqrt(mean(b.map(x=>(x-mb)**2)));
  if(Math.min(sa,sb)<.025||sa/sb<.7||sa/sb>1.43)return false;
  const target=Math.min(sa,sb);
  const residual=mean(a.map((x,i)=>Math.abs((x-ma)*target/sa-(b[i]-mb)*target/sb)));
  return residual<.035;
}
function boxDistance(a?:WebCardBox,b?:WebCardBox):number {
  if(!a||!b)return 1;
  return Math.max(Math.abs(a.x-b.x)/W,Math.abs(a.y-b.y)/H,Math.abs(a.width-b.width)/W,Math.abs(a.height-b.height)/H);
}
export function analyzeFrameWithStability(video:HTMLVideoElement,source:{x:number;y:number;width:number;height:number}):FrameAnalysis {
  const result=analyzeFrame(video,source);
  const history=histories.get(video)??[];histories.set(video,history);
  // Separate raw continuity for outlined-edge failures. A stable blank/table
  // alone never triggers; the caller also needs two actual artwork matches.
  const raw=rawHistories.get(video)??[];rawHistories.set(video,raw);
  if(result.sceneSignature){
    if(raw.length&&!sameStableAppearance(raw[raw.length-1],result.sceneSignature))raw.length=0;
    raw.push(result.sceneSignature);if(raw.length>STABILITY_WINDOW)raw.shift();
    result.sceneStable=raw.filter(s=>sameStableAppearance(s,result.sceneSignature)).length>=STABILITY_FRAMES;
  }else raw.length=0;
  // A single intermittent failed boundary sample (reflection, autofocus) is
  // not card removal. Still require three matching *positive* frames, latest
  // positive; discard history on consecutive misses or a changed appearance.
  if(!result.hasCard && history.length && !history[history.length-1].hasCard)history.length=0;
  const previous=[...history].reverse().find(f=>f.hasCard);
  if(result.hasCard&&previous&&(!sameStableAppearance(previous.signature,result.signature)||boxDistance(previous.box,result.box)>=.06))history.length=0;
  history.push(result);if(history.length>STABILITY_WINDOW)history.shift();
  result.isStable=result.hasCard&&history.filter(f=>f.hasCard&&boxDistance(f.box,result.box)<.06&&sameStableAppearance(f.signature,result.signature)).length>=STABILITY_FRAMES;
  return result;
}
export function resetAutoScan():void {histories=new WeakMap();rawHistories=new WeakMap();}
export function captureArtworkProbe(video:HTMLVideoElement,source:{x:number;y:number;width:number;height:number}):import('./robustArtwork').Artwork|null{
  if(!source.width||!source.height)return null;
  try{
    let canvas=artBuffers.get(video);
    if(!canvas){canvas=document.createElement('canvas');canvas.width=100;canvas.height=140;artBuffers.set(video,canvas);}
    const ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx)return null;
    ctx.drawImage(video,source.x,source.y,source.width,source.height,0,0,100,140);
    return {width:100,height:140,pixels:ctx.getImageData(0,0,100,140).data};
  }catch{return null;}
}
