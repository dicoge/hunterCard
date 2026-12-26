/** Browser-only small, throttled frame probe. It proposes a capture, never identifies
 * a card. Sample source pixels corresponding to the visible overlay (cover-fit).
 * No OCR, full-sized frame readback or photo upload on the preview loop.
 */
export interface FrameAnalysis {
  hasCard:boolean; isStable:boolean; confidence:number; brightness:number; edgeDensity:number;
  signature?: number[];
}
const W=48,H=64;
const STABILITY_FRAMES=3;
const buffers=new WeakMap<HTMLVideoElement,HTMLCanvasElement>();
let histories=new WeakMap<HTMLVideoElement,FrameAnalysis[]>();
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
  const hasCard=brightness>.055&&brightness<.965&&deviation>.045&&edgeDensity>.035;
  const signature:number[]=[];
  for(let y=0;y<8;y++)for(let x=0;x<6;x++){
    let s=0;for(let dy=0;dy<8;dy++)for(let dx=0;dx<8;dx++)s+=lum[(y*8+dy)*W+x*8+dx];
    signature.push(s/64);
  }
  return {hasCard,isStable:false,confidence:hasCard?1:0,brightness,edgeDensity,signature};
}
export function frameDistance(a?:number[],b?:number[]):number {
  if(!a||!b||a.length!==b.length||!a.length)return 1;
  return a.reduce((sum,v,i)=>sum+Math.abs(v-b[i]),0)/a.length;
}
export function analyzeFrameWithStability(video:HTMLVideoElement,source:{x:number;y:number;width:number;height:number}):FrameAnalysis {
  const result=analyzeFrame(video,source);
  const history=histories.get(video)??[];histories.set(video,history);
  history.push(result);if(history.length>STABILITY_FRAMES)history.shift();
  result.isStable=history.length===STABILITY_FRAMES&&history.every(f=>f.hasCard&&frameDistance(f.signature,result.signature)<.075);
  return result;
}
export function resetAutoScan():void {histories=new WeakMap();}
