"""Report verified exact official-art coverage, not scan accuracy. No network.
A duplicate catalog row using the same number and official URL does not count
twice. Generic merchant thumbnail signatures do not count as official art.
"""
import base64,collections,json,pathlib,re,sys
root=pathlib.Path(__file__).resolve().parent.parent
db=json.loads((root/'data/database.json').read_text())['cards']
index=json.loads((root/'data/local-art-robust-index.json').read_text())['entries']
manifest=json.loads((root/'data/official-art-grid-sample.json').read_text())
valid_url=re.compile(r'^https://hololive-official-cardgame\.com/wp-content/images/cardlist/[A-Za-z0-9_-]+/[A-Za-z0-9_-]+\.(png|jpe?g)$',re.I)
groups=collections.defaultdict(set);canonical=collections.defaultdict(set);missing_url=[]
for id,c in db.items():
    n=c['cardNumber'];u=c.get('officialImage','')
    if not valid_url.fullmatch(u):missing_url.append(id);continue
    groups[n].add(u);canonical[n,u].add(id)
verified={}
for r in manifest:
    p=r['number'],r['source']
    if p in verified or p not in canonical or set(r['ids'])!=canonical[p] or len(base64.b64decode(r['grid'],validate=True))!=576 or not re.fullmatch(r'[a-f0-9]{64}',r['sha256']):
        raise ValueError(f'invalid or duplicate manifest row {p}')
    verified[p]=r['grid']
actual={}
for n,ident,grid in index:
    if ident.startswith('official:'):
        p=n,ident[9:]
        if p in actual:raise ValueError(f'duplicate packed reference {p}')
        actual[p]=grid
assert actual==verified,'packed references differ from verified source-grid manifest'
have=set(actual);total=set(canonical)
per_series=collections.defaultdict(lambda: {'canonicalPairs':0,'verifiedPairs':0})
for n,u in sorted(total):
    series=n.split('-')[0]
    per_series[series]['canonicalPairs']+=1
    if (n,u) in have:per_series[series]['verifiedPairs']+=1
report={'catalogRows':len(db),'canonicalOfficialPairs':len(total),'verifiedOfficialPairs':len(have),'missingOfficialPairs':len(total-have),'catalogNumbers':len({c['cardNumber'] for c in db.values()}),'officialNumbers':len(groups),'numbersWithOfficialRef':len({n for n,u in have}),'numbersWithAllOfficialSiblings':sum(all((n,u) in have for u in urls) for n,urls in groups.items()),'cardsWithoutOfficialURL':len(missing_url),'sharedOfficialURLAcrossNumbers':sum(v>1 for v in collections.Counter(u for n,u in total).values()),'remainingBatchesAt138':(len(total-have)+137)//138,'packedTotalRefs':len(index),'series':dict(sorted(per_series.items()))}
print(json.dumps(report,indent=2,ensure_ascii=False))
