// Official hOCG setup uses seven cards drawn from the 50-card MAIN deck.
// Reference: publisher English official rules FAQ;
// https://en.hololive-official-cardgame.com/rules/question/faq/
// This is the initial draw only; mulligan penalties/turn rules are not simulated.
import { eligibleZone, type Deck, type DeckCard } from './deckRules';
import { categoryOf } from './cardCatalog';

export const OPENING_HAND_SIZE = 7;
export const OPENING_RULE_URL = 'https://en.hololive-official-cardgame.com/rules/question/faq/';
export type OpeningClass = 'debut' | '1st' | '2nd' | 'spot' | 'support' | 'unknown';
type OpeningMetadataRow = {cardNumber:string; type?:string; bloomLevel?:string; skillsJp?:{cardType?:string; bloomLevel?:string}};
export function openingClasses(rows: OpeningMetadataRow[]): Map<string, OpeningClass> {
  const observed = new Map<string, Set<OpeningClass>>();
  const contradictions = new Set<string>();
  for (const row of rows) {
    // A malformed but nonempty skill type must not mask a recognized catalog type.
    // If both are recognized and disagree, fail closed for the entire card number.
    const skillCategory = categoryOf(row.skillsJp?.cardType || '');
    const catalogCategory = categoryOf(row.type || '');
    if (skillCategory && catalogCategory && skillCategory !== catalogCategory) contradictions.add(row.cardNumber);
    const category = skillCategory ?? catalogCategory;
    let kind:OpeningClass = 'unknown';
    if(category==='support') kind='support';
    if(category==='holomen'){
      const bloom = (row.bloomLevel || row.skillsJp?.bloomLevel || '').trim().toLowerCase();
      if (bloom==='debut'||bloom==='1st'||bloom==='2nd'||bloom==='spot') kind=bloom;
    }
    if(!observed.has(row.cardNumber)) observed.set(row.cardNumber,new Set());
    if(kind!=='unknown')observed.get(row.cardNumber)!.add(kind);
  }
  return new Map([...observed].map(([num,classes])=>[num,classes.size===1&&!contradictions.has(num)?[...classes][0]:'unknown']));
}

export type OpeningCopy = {card:DeckCard; kind:OpeningClass};
export function openingPopulation(deck:Deck, classes:ReadonlyMap<string,OpeningClass> | undefined): OpeningCopy[] | null {
  const pool:OpeningCopy[]=[];
  for(const slot of deck.main){
    if (!Number.isSafeInteger(slot.qty) || slot.qty < 1 || pool.length + slot.qty > 1000 || eligibleZone(slot.card)!=='main') return null;
    const kind=classes?.get(slot.card.cardNumber) ?? 'unknown';
    for(let i=0;i<slot.qty;i++)pool.push({card:slot.card,kind});
  }
  return pool;
}
/** Fisher-Yates partial shuffle on an independent copy, with no replacements. */
export function drawOpeningHand(pool:OpeningCopy[],draw=OPENING_HAND_SIZE,rng:()=>number=Math.random): OpeningCopy[] | null {
  if(!Number.isInteger(draw)||draw<0||draw>pool.length)return null;
  const shuffled=pool.slice();
  for(let i=0;i<draw;i++){
    const r=rng(); if(!Number.isFinite(r)||r<0||r>=1)return null;
    const j=i+Math.floor(r*(shuffled.length-i));
    [shuffled[i],shuffled[j]]=[shuffled[j],shuffled[i]];
  }
  return shuffled.slice(0,draw);
}

function choose(n:number,k:number):number {
  if(k<0||k>n)return 0;
  k=Math.min(k,n-k);
  let result=1; for(let i=1;i<=k;i++)result=result*(n-k+i)/i;
  return result;
}
const safe=(...counts:number[])=>counts.every(c=>Number.isSafeInteger(c)&&c>=0&&c<=1000);
const clamp=(p:number)=>Math.max(0,Math.min(1,p));
/** Exact hypergeometric tail (not a Monte Carlo sample). */
export function probabilityAtLeast(population:number, hits:number, draw:number, atLeast:number):number|null {
  if(!safe(population,hits,draw,atLeast)||hits>population||draw>population||draw>OPENING_HAND_SIZE)return null;
  let sum=0;
  for(let k=atLeast;k<=Math.min(hits,draw);k++) sum+=choose(hits,k)*choose(population-hits,draw-k);
  return clamp(sum/choose(population,draw));
}
/** Exact joint tail with overlapping groups. A copy in both contributes to
 * BOTH predicates but appears only once in the draw. */
export function probabilityBoth(pool:OpeningCopy[], a:(c:OpeningCopy)=>boolean,b:(c:OpeningCopy)=>boolean,
    minA:number,minB:number,draw=OPENING_HAND_SIZE):number|null {
  if(!safe(pool.length,minA,minB,draw)||draw>pool.length||draw>OPENING_HAND_SIZE)return null;
  let both=0,aOnly=0,bOnly=0,neither=0;
  for(const c of pool){const aa=a(c),bb=b(c);if(aa&&bb)both++;else if(aa)aOnly++;else if(bb)bOnly++;else neither++;}
  let sum=0;
  for(let x=0;x<=Math.min(both,draw);x++)for(let y=0;y<=Math.min(aOnly,draw-x);y++)
    for(let z=0;z<=Math.min(bOnly,draw-x-y);z++){
      if(x+y<minA||x+z<minB)continue;
      const w=draw-x-y-z;
      sum+=choose(both,x)*choose(aOnly,y)*choose(bOnly,z)*choose(neither,w);
    }
  return clamp(sum/choose(pool.length,draw));
}
