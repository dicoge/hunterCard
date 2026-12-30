import {validateRecognitionImages} from './recognitionImagePolicy';
/** Keep the exact captured frame on the device, not another later video frame.
 * Local scan encodes only its crop. Only an explicitly consented cloud retry
 * calls cloudImages(), restoring the original whole-frame + padded crop input. */
export type SourceRect={x:number;y:number;width:number;height:number};
export type WebSnapshot={uri:string;cloudImages?:()=>string[];localGuideImage?:()=>string|null};
export function takeWebScanSnapshot(video:HTMLVideoElement,options:{quality?:number;crop?:SourceRect;maxDimension?:number;cloudCrop?:SourceRect;guideCrop?:SourceRect},createCanvas:()=>HTMLCanvasElement=()=>document.createElement('canvas')):WebSnapshot|null {
 const w=video.videoWidth,h=video.videoHeight;if(!w||!h)return null;
 const full={x:0,y:0,width:w,height:h};
 const crop=options.crop??full;
 const encode=(source:CanvasImageSource,rect:SourceRect,max:number,quality:number)=>{
  const c=createCanvas(),scale=Math.min(1,max/Math.max(rect.width,rect.height));
  c.width=Math.max(1,Math.round(rect.width*scale));c.height=Math.max(1,Math.round(rect.height*scale));
  const ctx=c.getContext('2d');if(!ctx)return null;
  ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';ctx.drawImage(source,rect.x,rect.y,rect.width,rect.height,0,0,c.width,c.height);
  return c.toDataURL('image/jpeg',quality);
 };
 if(!options.cloudCrop){const uri=encode(video,crop,options.maxDimension??2048,options.quality??.8);return uri?{uri}:null;}
 // Freeze one source frame. The bound retains more detail than either of the
 // encoded outputs while avoiding an unbounded high-resolution canvas on phones.
 const snapshot=createCanvas(),scale=Math.min(1,3072/Math.max(w,h));snapshot.width=Math.max(1,Math.round(w*scale));snapshot.height=Math.max(1,Math.round(h*scale));
 const ctx=snapshot.getContext('2d');if(!ctx)return null;
 ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';ctx.drawImage(video,0,0,w,h,0,0,snapshot.width,snapshot.height);
 const map=(r:SourceRect):SourceRect=>({x:r.x*snapshot.width/w,y:r.y*snapshot.height/h,width:r.width*snapshot.width/w,height:r.height*snapshot.height/h});
 const uri=encode(snapshot,map(crop),options.maxDimension??1536,options.quality??.88);if(!uri)return null;
 const cloudRect=map(options.cloudCrop),all=map(full);
 const cloudImages=()=>{
  for(const quality of [.92,.82,.72]){
   const f=encode(snapshot,all,2048,quality),c=encode(snapshot,cloudRect,1536,quality);
   // Preserve the existing validated two-image provider contract. Do not send
   // an oversized pair that will fail before the model receives the request.
   if(f&&c&&validateRecognitionImages([f,c]).ok)return[f,c];
  }
  return[uri];
 };
 const guide=options.guideCrop??options.cloudCrop;
 // The recovered outline may be quantized or partly hidden. If the first
 // local identification is weak, inspect a different bounded view of the
 // same frame. No extra camera capture or upload.
 const different=(a:SourceRect,b:SourceRect)=>(['x','y','width','height'] as const).some(k=>Math.abs(a[k]-b[k])>=1);
 const fallback=different(guide,crop)?guide:different(options.cloudCrop,crop)?options.cloudCrop:null;
 const localGuideImage=fallback?()=>encode(snapshot,map(fallback),1536,.88):undefined;
 return{uri,cloudImages,localGuideImage};
}
