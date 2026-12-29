// autoScanService stand-in: every frame is a stable card unless the test sets
// globalThis.__frameStable = false (the card is being moved), so the web auto-scan loop
// fires whenever it is allowed to (scripts/test-scan-v39-web-autoscan.mjs).
export function analyzeFrameWithStability() {
  const stable = globalThis.__frameStable !== false;
  return { isStable: stable, confidence: stable ? 0.99 : 0.2, hasCard: stable, signature: Array(48).fill(stable ? 0.55 : 0.15) };
}
export function resetAutoScan() {}
export function frameDistance(a,b){return Math.abs(a[0]-b[0]);}

export function sameStableAppearance(a,b){return frameDistance(a,b)<.075;}

export const analyzeFrame=analyzeFrameWithStability;

// The legacy service-failure fixture has no pixel decoder or local artwork probe.
export function captureArtworkProbe(){return null;}
