/**
 * Closed portrait-card boundary in a small padded viewfinder. Texture alone is
 * not a card. Four directional edges must be supported over most of the side,
 * at a plausible size/aspect, not simply a busy textured region.
 *
 * This is geometric evidence, not semantic recognition: a printed photo of a
 * card (or an identically shaped object) cannot be distinguished by geometry.
 * Keep actual recognition and explicit user confirmation separate.
 */
import { detectCardRegion } from './cardRegionDetector';
export interface WebCardBox { x:number; y:number; width:number; height:number }
const W=48,H=64;
const MIN_CONTRAST=.055;
const MIN_SUPPORT=.65;
const MIN_SIGN=.80;
type Side={support:number; sign:number; strength:number; run:number};
type Prefix={pos:Float32Array; neg:Float32Array; strength:Float32Array; diff:Float32Array};
function edgePrefix(length:number,read:(i:number)=>number):Prefix{
  const pos=new Float32Array(length+1),neg=new Float32Array(length+1),strength=new Float32Array(length+1),diffs=new Float32Array(length);
  for(let i=0;i<length;i++){
    const diff=read(i);diffs[i]=diff;
    pos[i+1]=pos[i]+(diff>MIN_CONTRAST?1:0);
    neg[i+1]=neg[i]+(diff < -MIN_CONTRAST?1:0);
    strength[i+1]=strength[i]+Math.abs(diff);
  }
  return {pos,neg,strength,diff:diffs};
}
function stats(p:Prefix,start:number,end:number):Side{
  // Ignore corners (small chamfers and perspective errors).
  const inset=Math.max(1,Math.floor((end-start)*.10));
  const lo=start+inset,hi=end-inset,len=hi-lo;
  if(len<=0)return {support:0,sign:0,strength:0,run:0};
  const up=p.pos[hi]-p.pos[lo],down=p.neg[hi]-p.neg[lo];
  const support=(up+down)/len,sign=Math.max(up,down)/Math.max(1,up+down),strength=(p.strength[hi]-p.strength[lo])/len;
  if(support<MIN_SUPPORT||sign<MIN_SIGN||strength<MIN_CONTRAST)return {support,sign,strength,run:0};
  const polarity=up>=down?1:-1;
  let longest=0,run=0,gap=0;
  for(let i=lo;i<hi;i++){
    if(p.diff[i]*polarity>MIN_CONTRAST){run+=1+gap;gap=0;longest=Math.max(longest,run);}
    else if(gap===0&&run>0){gap=1;}else{run=0;gap=0;}
  }
  return {support,sign,strength,run:longest/len};
}
function score(s:Side):number{
  return s.support>=MIN_SUPPORT&&s.sign>=MIN_SIGN&&s.strength>=MIN_CONTRAST&&s.run>=.36
    ? s.support*s.sign*Math.min(1,s.strength/.12) : 0;
}
export function findWebCardBoundary(luma:ArrayLike<number>):WebCardBox|null{
  if(luma.length!==W*H)return null;
  const vertical:Prefix[]=[],horizontal:Prefix[]=[];
  for(let x=2;x<=W-2;x++)vertical[x]=edgePrefix(H,y=>
    (luma[y*W+x]+luma[y*W+x+1]-luma[y*W+x-1]-luma[y*W+x-2])/2);
  for(let y=2;y<=H-2;y++)horizontal[y]=edgePrefix(W,x=>
    (luma[y*W+x]+luma[(y+1)*W+x]-luma[(y-1)*W+x]-luma[(y-2)*W+x])/2);
  let best:WebCardBox|null=null,bestScore=0;
  // Padded grid is nearly card aspect. A real upright card's grid aspect
  // remains ~1.35 (allow moderate tilt), a phone is typically >=1.8.
  for(let left=2;left<=W-24;left++)for(let right=left+23;right<=W-2;right++){
    const width=right-left;
    const minHeight=Math.max(28,Math.ceil(width*1.19));
    const maxHeight=Math.min(H-4,Math.floor(width*1.59));
    for(let top=2;top+minHeight<=H-2;top++){
      const a=score(stats(horizontal[top],left,right));
      if(a===0)continue;
      for(let height=minHeight;height<=maxHeight && top+height<=H-2;height++){
        const bottom=top+height;
        const b=score(stats(horizontal[bottom],left,right));
        if(!b)continue;
        const c=score(stats(vertical[left],top,bottom)),d=score(stats(vertical[right],top,bottom));
        if(!c||!d)continue;
        const area=width*height/(W*H);
        if(area<.27||area>.92)continue;
        // Favor fully closed larger rectangles over short interior pattern edges.
        const total=(a+b+c+d)/4+area*.18;
        if(total>bestScore){bestScore=total;best={x:left,y:top,width,height};}
      }
    }
  }
  if(best)return best;
  // The existing connected-component detector finds a closed solid portrait
  // outline even when one side has nearly the same tone as its surroundings.
  // Require at least two continuous directional sides, in addition to the closed component near its actual boundary, not
  // a component/texture verdict alone.
  const region=detectCardRegion({width:W,height:H,data:Array.from(luma,v=>Math.round(v*255))},{x:0,y:0,width:W,height:H},{x:4,y:4,width:40,height:56});
  if(region.status==='card'&&region.box){
    const left=Math.round(region.box.x*W),right=Math.round((region.box.x+region.box.width)*W);
    const top=Math.round(region.box.y*H),bottom=Math.round((region.box.y+region.box.height)*H);
    const strongest=(prefix:Prefix[],position:number,lo:number,hi:number)=>Math.max(...[-1,0,1].map(delta=>prefix[position+delta]?score(stats(prefix[position+delta],lo,hi)):0));
    const edges=[strongest(vertical,left,top,bottom),strongest(vertical,right,top,bottom),strongest(horizontal,top,left,right),strongest(horizontal,bottom,left,right)];
    const width=right-left,height=bottom-top;
    if(width>=23&&height>=28&&height/width>=1.19&&height/width<=1.59&&edges.filter(e=>e>0).length>=2)return{x:left,y:top,width,height};
  }
  // If a card is flush to a camera/overlay boundary, the far two edges may
  // be clipped. Accept only two adjacent unusually continuous, strong edges
  // whose implied *large* portrait rectangle ends exactly at the other two
  // image boundaries. This is not a generic texture fallback.
  function areaContrast(side:'top'|'bottom'|'left'|'right',edge:number,start:number,end:number):boolean{
    const inward=side==='left'||side==='top'?1:-1;
    const horizontalEdge=side==='top'||side==='bottom';
    const inset=Math.max(1,Math.floor((end-start)*.10));
    let up=0,down=0,total=0,mean=0;
    for(let t=start+inset;t<end-inset;t++){
      const inside:number[]=[],outside:number[]=[];
      for(let d=2;d<=5;d++){
        const a=edge+d*inward,b=edge-d*inward;
        if(a<0||b<0||a>=(horizontalEdge?H:W)||b>=(horizontalEdge?H:W))continue;
        inside.push(luma[horizontalEdge?a*W+t:t*W+a]);outside.push(luma[horizontalEdge?b*W+t:t*W+b]);
      }
      if(inside.length<3)continue;
      inside.sort((a,b)=>a-b);outside.sort((a,b)=>a-b);
      const mid=Math.floor(inside.length/2);const contrast=inside[mid]-outside[mid];
      total++;mean+=Math.abs(contrast);
      if(contrast>.065)up++;if(contrast<-.065)down++;
    }
    return total>0&&Math.max(up,down)/total>=.72&&mean/total>=.09;
  }
  const clipped=(s:Side)=>s.support>=.84&&s.sign>=.90&&s.strength>=.12&&s.run>=.72;
  for(const horizontalSide of ['top','bottom'] as const)for(const verticalSide of ['left','right'] as const){
    for(let x=2;x<=10;x++)for(let y=2;y<=15;y++){
      const left=verticalSide==='left'?x:0,right=verticalSide==='left'?W:W-x;
      const top=horizontalSide==='top'?y:0,bottom=horizontalSide==='top'?H:H-y;
      const width=right-left,height=bottom-top,aspect=height/width;
      if(width/W<.76||height/H<.75||aspect<1.19||aspect>1.59)continue;
      const hs=horizontalSide==='top'?top:bottom,vs=verticalSide==='left'?left:right;
      if(clipped(stats(horizontal[hs],left,right))&&clipped(stats(vertical[vs],top,bottom))&&areaContrast(horizontalSide,hs,left,right)&&areaContrast(verticalSide,vs,top,bottom))return {x:left,y:top,width,height};
    }
  }
  return null;
}
