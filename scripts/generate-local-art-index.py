"""Build a compact suggestion-only index from repository's existing card thumbnails.
Requires Pillow for this offline maintenance tool; app runtime has no new dependencies.
No downloads. A card-number keyed thumbnail is not proof of exact printing.
"""
import json, pathlib, re, base64
from PIL import Image
root=pathlib.Path(__file__).resolve().parent.parent
result=[]
for path in sorted((root/'data/images').glob('*.jpg')):
    if not re.fullmatch(r'h[A-Z]{1,3}\d{2}-\d{3}',path.stem): continue
    with Image.open(path) as im:
        im=im.convert('RGB'); w,h=im.size
        if not .67<=w/h<=.79: continue
        # Same crop as the local pixel descriptor; 8x8 means from 24x32 blocks.
        cropped=im.crop((int(w*.04),int(h*.04),int(w*.96),int(h*.96)))
        thumb=cropped.resize((8,8),Image.Resampling.BOX)
        result.append([path.stem,base64.b64encode(thumb.tobytes()).decode()])
(root/'data/local-art-suggestions.json').write_text(json.dumps(result,separators=(',',':'))+'\n')
print(len(result),'number-keyed thumbnail signatures')
