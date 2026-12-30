"""Build compact number-suggestion signatures (12x16 RGB, no network).
Historical number-keyed thumbnails cannot prove exact printing.
The bounded official grid sample is source URL/hash documented; refresh with newly
catalogued publisher references via the verified catalog process, not bulk scraping.
"""
import base64,json,pathlib,re
from PIL import Image
root=pathlib.Path(__file__).resolve().parent.parent
rows=[]
for f in sorted((root/'data/images').glob('*.jpg')):
    if not re.fullmatch(r'h(?:[A-Z]{1,3}\d{2,3}|PR)-\d{3}',f.stem):continue
    im=Image.open(f).convert('RGBA')
    b=Image.new('RGBA',im.size,'white');b.alpha_composite(im);im=b.convert('RGB')
    w,h=im.size
    if not .67<=w/h<=.79:continue
    g=im.crop((int(w*.04),int(h*.04),int(w*.96),int(h*.96))).resize((12,16),Image.Resampling.BOX)
    rows.append([f.stem,'thumbnail:'+f.stem,base64.b64encode(g.tobytes()).decode()])
db=json.loads((root/'data/database.json').read_text())['cards']
official=json.loads((root/'data/official-art-grid-sample.json').read_text())
for r in official:
    assert re.fullmatch(r'h(?:[A-Z]{1,3}\d{2,3}|PR)-\d{3}',r['number'])
    assert re.fullmatch(r'[a-f0-9]{64}',r['sha256'])
    assert len(base64.b64decode(r['grid'],validate=True))==12*16*3
    assert r['source'].startswith('https://hololive-official-cardgame.com/wp-content/images/cardlist/')
    assert all(i in db and db[i]['officialImage']==r['source'] and db[i]['cardNumber']==r['number'] for i in r['ids'])
    rows.append([r['number'],'official:'+r['source'],r['grid']])
(root/'data/local-art-robust-index.json').write_text(json.dumps({'version':1,'width':12,'height':16,'entries':rows},separators=(',',':'))+'\n')
print(len(rows),'number suggestion refs /',len(set(r[0] for r in rows)),'card numbers')
