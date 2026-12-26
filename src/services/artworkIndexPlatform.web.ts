import type { ArtworkRefreshPlatform } from './artworkIndexRefresh';
export function artworkIndexPlatform():ArtworkRefreshPlatform|null{
 if(typeof window==='undefined'||!globalThis.crypto?.subtle||typeof globalThis.fetch!=='function')return null;
 return {origin:window.location.origin,fetch:globalThis.fetch.bind(globalThis),sha256:async text=>{
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
 }};
}
