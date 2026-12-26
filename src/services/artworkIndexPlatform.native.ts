import type { ArtworkRefreshPlatform } from './artworkIndexRefresh';
import { createCatalogPlatform } from './catalog/catalogPlatform';
import { PRODUCTION_ORIGIN } from '../config/apiOrigin';
const CACHE='artwork-index/verified.json';
export function artworkIndexPlatform():ArtworkRefreshPlatform|null{
 const platform=createCatalogPlatform();if(!platform)return null;
 return {origin:PRODUCTION_ORIGIN,fetch:platform.fetch,sha256:platform.sha256,
  readCache:()=>platform.fs.readText(CACHE),
  // Contains only re-downloadable public index bytes. Restore verifies the
  // complete payload; interrupted writes never replace the bundled fallback.
  writeCache:text=>platform.fs.writeText(CACHE,text)};
}
