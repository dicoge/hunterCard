import { PRODUCTION_ORIGIN } from '../config/apiOrigin';

/** Web previews use their own deployment. Native fetch requires an absolute
 * URL; it has no browser origin. Only the index and valid monthly JSON paths
 * may be resolved, never an arbitrary URL from remote report content. */
export function tournamentDataUrl(platform: string, path: string): string {
  if (!/^\/data\/tournaments\/(?:index|\d{4}-(?:0[1-9]|1[0-2]))\.json$/.test(path)) {
    throw new Error('Invalid tournament data path');
  }
  return platform === 'web' ? path : `${PRODUCTION_ORIGIN}${path}`;
}
