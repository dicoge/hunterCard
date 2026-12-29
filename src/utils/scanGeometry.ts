export interface Size {
  width: number;
  height: number;
}

export interface Rect extends Size {
  x: number;
  y: number;
}

export interface CropOptions {
  padXRatio?: number;
  padYRatio?: number;
}

export function clampRectToBounds(rect: Rect, bounds: Size): Rect {
  const x = Math.max(0, Math.min(bounds.width, rect.x));
  const y = Math.max(0, Math.min(bounds.height, rect.y));
  const maxW = Math.max(0, bounds.width - x);
  const maxH = Math.max(0, bounds.height - y);
  return {
    x,
    y,
    width: Math.max(0, Math.min(maxW, rect.width)),
    height: Math.max(0, Math.min(maxH, rect.height)),
  };
}

/**
 * Convert a rectangle measured in the rendered video element coordinate space
 * to source video pixels when CSS object-fit: cover is used.
 */
export function mapCoverRectToSource(
  rendered: Size,
  source: Size,
  rect: Rect,
  options: CropOptions = {},
): Rect {
  if (rendered.width <= 0 || rendered.height <= 0 || source.width <= 0 || source.height <= 0) {
    return { x: 0, y: 0, width: source.width, height: source.height };
  }

  const scale = Math.max(rendered.width / source.width, rendered.height / source.height);
  const displayedWidth = source.width * scale;
  const displayedHeight = source.height * scale;
  const offsetX = (displayedWidth - rendered.width) / 2;
  const offsetY = (displayedHeight - rendered.height) / 2;

  const padX = rect.width * (options.padXRatio ?? 0);
  const padY = rect.height * (options.padYRatio ?? 0);
  const padded = {
    x: rect.x - padX,
    y: rect.y - padY,
    width: rect.width + padX * 2,
    height: rect.height + padY * 2,
  };

  return clampRectToBounds({
    x: (padded.x + offsetX) / scale,
    y: (padded.y + offsetY) / scale,
    width: padded.width / scale,
    height: padded.height / scale,
  }, source);
}

/**
 * Convert an overlay rectangle measured in viewport/page coordinates to source
 * video pixels. The overlay and video elements can have non-zero origins; only
 * the overlay's video-local rectangle is passed into the object-fit: cover map.
 */
export function mapViewportRectToSource(
  videoViewport: Rect,
  source: Size,
  overlayViewport: Rect,
  options: CropOptions = {},
): Rect {
  return mapCoverRectToSource(
    { width: videoViewport.width, height: videoViewport.height },
    source,
    {
      x: overlayViewport.x - videoViewport.x,
      y: overlayViewport.y - videoViewport.y,
      width: overlayViewport.width,
      height: overlayViewport.height,
    },
    options,
  );
}
/** A live browser viewfinder measurement wins over a stale onLayout snapshot.
 * Discard invisible or off-video elements, including inactive navigation pages.
 * Both browser preview probes and shutter crops use the same viewport space. */
export function chooseWebOverlayRect(video: Rect, candidates: readonly Rect[], fallback: Rect): Rect {
  for (const r of candidates) {
    if (![r.x, r.y, r.width, r.height].every(Number.isFinite) || r.width < 32 || r.height < 44
      || r.width / r.height < .65 || r.width / r.height > .8) continue;
    const overlapW = Math.max(0, Math.min(video.x + video.width, r.x + r.width) - Math.max(video.x, r.x));
    const overlapH = Math.max(0, Math.min(video.y + video.height, r.y + r.height) - Math.max(video.y, r.y));
    if (overlapW * overlapH >= r.width * r.height * .98) return r;
  }
  return fallback;
}

/** Convert a confirmed 48×64 padded-preview card box to shutter-crop-relative
 * coordinates. If the actual card is cut off by the shutter crop, do not
 * pretend the clipped rectangle is a complete card. */
export function previewCardBounds(probe:Rect,crop:Rect,box:{x:number;y:number;width:number;height:number}):Rect|undefined {
  if(![probe.x,probe.y,probe.width,probe.height,crop.x,crop.y,crop.width,crop.height,box.x,box.y,box.width,box.height].every(Number.isFinite)
    ||probe.width<=0||probe.height<=0||crop.width<=0||crop.height<=0||box.width<=0||box.height<=0||box.x<0||box.y<0||box.x+box.width>48||box.y+box.height>64)return undefined;
  const left=probe.x+box.x*probe.width/48,top=probe.y+box.y*probe.height/64;
  const right=left+box.width*probe.width/48,bottom=top+box.height*probe.height/64;
  const x0=Math.max(left,crop.x),y0=Math.max(top,crop.y),x1=Math.min(right,crop.x+crop.width),y1=Math.min(bottom,crop.y+crop.height);
  if(x1<=x0||y1<=y0||(x1-x0)*(y1-y0)/(right-left)/(bottom-top)<.92)return undefined;
  return {x:(x0-crop.x)/crop.width,y:(y0-crop.y)/crop.height,width:(x1-x0)/crop.width,height:(y1-y0)/crop.height};
}

/** Recover an entire portrait card that extends just outside the visible frame
 * but is still fully inside the padded probe. Do not crop to a guessed, clipped
 * or tiny component. The source is the real camera pixels, not CSS geometry. */
export function recoverPaddedCardCrop(probe:Rect,frame:Rect,box:Rect):Rect|undefined{
  if(![probe.x,probe.y,probe.width,probe.height,frame.x,frame.y,frame.width,frame.height,box.x,box.y,box.width,box.height].every(Number.isFinite)
     ||probe.width<=0||probe.height<=0||frame.width<=0||frame.height<=0
     ||box.x<1||box.y<1||box.x+box.width>47||box.y+box.height>63)return undefined;
  const full={x:probe.x+box.x*probe.width/48,y:probe.y+box.y*probe.height/64,width:box.width*probe.width/48,height:box.height*probe.height/64};
  if(full.width/full.height<.67||full.width/full.height>.79||full.width*full.height/(frame.width*frame.height)<.55)return undefined;
  // Use the normal frame for a fully enclosed card: no new crop regression.
  const left=Math.max(full.x,frame.x),top=Math.max(full.y,frame.y),right=Math.min(full.x+full.width,frame.x+frame.width),bottom=Math.min(full.y+full.height,frame.y+frame.height);
  const fraction=Math.max(0,right-left)*Math.max(0,bottom-top)/(full.width*full.height);
  if(fraction>=.985||fraction<.72)return undefined;
  return full;
}
