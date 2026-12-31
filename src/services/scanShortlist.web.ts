import {rankArtwork, type Match, type Reference, type RobustVector} from './robustArtwork';

// Only for the local web suggestion pass, not an alternative ranking API.
// Number suggestions require <= .04. Both confidence tests can depend on
// a different number out to .048 or .049. All distance contributions are
// nonnegative: outside .055, preserve peer existence and recompute every
// sibling of a possible match, including far-away variants in exact order.
export function scanShortlist(q: RobustVector[], refs: Reference[]): Match[] {
  if (!q.length) return [];
  const D = 12*16*4 + 16*11 + 15*12;
  if (q.some(v=>v.length!==D)) return rankArtwork(q,refs);
  const bound=.055*D, near=new Set<string>(), out:Match[]=[];
  for (const ref of refs) {
    const a=ref.vector;
    if (a.length!==D) continue;
    let best=Infinity;
    for (const b of q) {
      let sum=0, i=0;
      const limit=Math.min(best*D,bound);
      for (;i<D;i++) {
        sum+=Math.min(.9,Math.abs(a[i]-b[i]));
        if (sum>limit) break;
      }
      if (i===D) best=Math.min(best,sum/D);
    }
    if (best<=.04) near.add(ref.number);
    out.push({ref,distance:best});
  }
  if (!near.size) return [];
  let tail:Match|null=null;
  const kept:Match[]=[];
  for (const row of out) {
    if (Number.isFinite(row.distance)) kept.push(row);
    else if (near.has(row.ref.number)) kept.push(...rankArtwork(q,[row.ref]));
    else if (!tail) tail={ref:row.ref,distance:1};
  }
  if (tail) kept.push(tail);
  return kept.sort((a,b)=>a.distance-b.distance);
}
