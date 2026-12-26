/** Deterministic 48×64 preview samples, no camera uploads and no private photos. */
export const W=48,H=64;
export function frame(fn) {
  const p=new Uint8ClampedArray(W*H*4);
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){
    const v=fn(x,y);
    const c=Array.isArray(v)?v:[v,v,v];
    const k=(y*W+x)*4; p[k]=c[0];p[k+1]=c[1];p[k+2]=c[2];p[k+3]=255;
  }
  return p;
}
export function sceneWithCard(card,{contrast=1,offset=0,dx=0,dy=0,background=34,glare=false}={}){
  const original=Buffer.from(card.rgba,'base64');
  const left=5+dx,top=5+dy,w=38,h=53;
  return frame((x,y)=>{
    if(x<left||x>=left+w||y<top||y>=top+h)return background+(((x*13+y*7)%9)-4);
    const ox=Math.min(card.width-1,Math.floor((x-left)*card.width/w));
    const oy=Math.min(card.height-1,Math.floor((y-top)*card.height/h));
    const k=(oy*card.width+ox)*4;
    const reflection=glare?Math.max(0,50-8*Math.abs(x-(y*.25+15))):0;
    return [0,1,2].map(c=>original[k+c]*contrast+offset+reflection);
  });
}
