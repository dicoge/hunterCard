"""Incrementally stage bounded official art grids, including exact-print siblings.

Bounded maintenance (manual or explicitly enabled in official sync). Reads existing index,
DB, and prior source-grid manifest. Fetches only declared official publisher URL
for canonical catalog rows, 2 workers, up to 138 images per run, no redirects,
3 MiB response max, 12 s socket timeout. One unexpected access/parse error stops
new requests. Outputs staged JSON after each successful pair; no repository
source/manifest writes unless operator explicitly merges the staged file.
No raw image files are saved or committed; hashes and URL preserve provenance.
"""
import argparse,base64,collections,concurrent.futures,hashlib,io,json,pathlib,re,subprocess,sys,time,urllib.error,urllib.request
from PIL import Image
ROOT=pathlib.Path(__file__).resolve().parent.parent
p=argparse.ArgumentParser(description=__doc__)
p.add_argument('--limit',type=int,default=30,choices=range(1,139),metavar='1..138')
p.add_argument('--output',required=True,type=pathlib.Path,help='staged complete manifest JSON, outside repository source path')
p.add_argument('--dry-run',action='store_true',help='list selected URLs, no network')
p.add_argument('--auto',action='store_true',help='prioritize newly added canonical official printings, then missing card numbers; bounded batch')
p.add_argument('--queue-output',type=pathlib.Path,help='stage remaining new-print URL queue; auto only')
p.add_argument('--exact-source',action='append',default=[],help='prioritize an exact canonical official image URL, bounded by --limit')
p.add_argument('--catalog-baseline',type=pathlib.Path,help='exact baseline catalog JSON for archive checkouts without Git; --auto only')
p.add_argument('--resume',type=pathlib.Path,help='previous staged manifest, preserves successful rows')
args=p.parse_args()
existing=ROOT/'data/official-art-grid-sample.json'
queue_path=ROOT/'data/official-art-grid-queue.json'
if args.catalog_baseline and not args.auto:
    p.error('--catalog-baseline requires --auto')
if args.queue_output and (not args.auto or args.queue_output.resolve()==queue_path.resolve()):
    p.error('--queue-output requires --auto and a staged destination')
if args.output.resolve()==existing.resolve():
    p.error('Use staged output path, then review and merge explicitly.')
PRIORITY=['C','U','R','RR','OSR','S','SR','UR','OUR','P','SY']
URL=re.compile(r'^https://hololive-official-cardgame\.com/wp-content/images/cardlist/[a-zA-Z0-9_-]+/[a-zA-Z0-9_-]+\.(?:png|jpe?g)$',re.I)
MAX_BYTES=3*1024*1024
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,req,fp,code,msg,headers,newurl):
        raise urllib.error.HTTPError(req.full_url,code,'redirect refused',headers,fp)
def grid(data):
    im=Image.open(io.BytesIO(data))
    assert im.format in ('PNG','JPEG'),f'Unexpected image format {im.format}'
    w,h=im.size
    if w<24 or h<32 or w*h>8_000_000 or not .67<=w/h<=.79:
        raise ValueError(f'invalid portrait artwork dimensions {w}×{h}')
    im=im.convert('RGBA')
    b=Image.new('RGBA',im.size,'white');b.alpha_composite(im);im=b.convert('RGB')
    g=im.crop((int(w*.04),int(h*.04),int(w*.96),int(h*.96))).resize((12,16),Image.Resampling.BOX)
    return base64.b64encode(g.tobytes()).decode()
db=json.loads((ROOT/'data/database.json').read_text())['cards']
index=json.loads((ROOT/'data/local-art-robust-index.json').read_text())['entries']
staged=json.loads((args.resume or existing).read_text())
groups=collections.defaultdict(list)
for id,c in db.items():
    n=c.get('cardNumber','')
    if n and URL.fullmatch(c.get('officialImage','')):groups[n.lower()].append((id,c))
all_numbers={c['cardNumber'].lower() for c in db.values() if c.get('cardNumber')}
known={r[0].lower() for r in index}
# Only accept prior staged source records validated against current canonical rows.
# An obsolete canonical URL may be retired automatically; malformed data still fails.
validated=[]
for r in staged:
    if not (URL.fullmatch(r['source']) and re.fullmatch('[a-f0-9]{64}',r['sha256']) and len(base64.b64decode(r['grid'],validate=True))==576):
        raise ValueError(f'invalid prior source grid {r.get("number")}')
    ids=sorted(i for i,c in groups[r['number'].lower()] if c['officialImage']==r['source'])
    if not ids:
        if args.auto:
            print('Retire non-canonical source:',r['number'],flush=True)
            continue
        raise ValueError(f'invalid prior source grid {r.get("number")}')
    validated.append({**r,'ids':ids})
    known.add(r['number'].lower())
staged=validated
missing=sorted(all_numbers-known,key=lambda n:(not n.startswith('hbp10-'),n))
print(f'{len(all_numbers)} catalog numbers; {len(all_numbers&known)} covered; {len(missing)} missing',flush=True)
selected=[]
retry={}
now=int(time.time())
pending_before=json.loads(queue_path.read_text()) if queue_path.exists() else {'version':1,'pending':[]}
if pending_before.get('version')!=1 or not isinstance(pending_before.get('pending'),list) or len(pending_before['pending'])>8000:
    raise ValueError('invalid artwork queue')
host_not_before=pending_before.get('hostNotBefore',0)
if type(host_not_before) is not int or host_not_before<0:raise ValueError('invalid official image host backoff')
seen_sources={(r['number'].lower(),r['source']) for r in staged}
canonical_pairs={(n,c['officialImage']) for n,rows in groups.items() for _,c in rows}
print(f'{len(canonical_pairs)} exact official (number, URL) pairs; {len(canonical_pairs & seen_sources)} covered; {len(canonical_pairs-seen_sources)} missing',flush=True)
def add_source(n,source):
    if host_not_before>now or (n,source) in seen_sources or len(selected)>=args.limit or retry.get(source,{}).get('notBefore',0)>now:return
    rows=[(i,c) for i,c in groups[n] if c['officialImage']==source]
    if not rows:return
    seen_sources.add((n,source))
    selected.append(dict(number=rows[0][1]['cardNumber'],source=source,ids=sorted(i for i,_ in rows)))
pending_new=[]
requested_sources=[]
for source in args.exact_source:
    candidates=[n for n,rows in groups.items() if any(c['officialImage']==source for _,c in rows)]
    if len(candidates)!=1: raise ValueError('exact source is not an unambiguous canonical official URL: '+source)
    requested_sources.append((candidates[0],source))
if args.auto:
    # The workflow checks out main then modifies the canonical JSON in place.
    # Any newly introduced official image is highest priority, including a
    # new SR/P/UR of an already indexed number. Never inherit a sibling grid.
    base=json.loads(args.catalog_baseline.read_text() if args.catalog_baseline else subprocess.check_output(['git','show','HEAD:data/database.json'],cwd=ROOT,text=True))['cards']
    prior={(c.get('cardNumber','').lower(),c.get('officialImage')) for c in base.values()}
    new_sources=sorted({(n,c['officialImage']) for n,rows in groups.items() for _,c in rows if (n,c['officialImage']) not in prior})
    canonical_sources={c['officialImage'] for rows in groups.values() for _,c in rows}
    backoff=pending_before.get('retry',[])
    if not isinstance(backoff,list) or len(backoff)>8000:raise ValueError('invalid artwork retry queue')
    for row in backoff:
        if not isinstance(row,dict) or not isinstance(row.get('source'),str) or not URL.fullmatch(row['source']) or type(row.get('attempts')) is not int or type(row.get('notBefore')) is not int or not 1<=row['attempts']<=12 or row['notBefore']<0:
            raise ValueError('invalid artwork retry record')
        if row['source'] in canonical_sources:retry[row['source']]={'attempts':row['attempts'],'notBefore':row['notBefore']}
    known_pending=set()
    for row in pending_before['pending']:
        if not isinstance(row,dict) or not isinstance(row.get('number'),str) or not isinstance(row.get('source'),str):
            raise ValueError('invalid artwork queue row')
        n=row['number'].lower();source=row['source']
        if not URL.fullmatch(source):raise ValueError('non-official queued source')
        if any(c['officialImage']==source for _,c in groups[n]) and source not in known_pending:
            pending_new.append((n,source));known_pending.add(source)
    for n,source in new_sources:
        if source not in known_pending:
            pending_new.append((n,source));known_pending.add(source)
    # FIFO ensures a large new expansion still receives every exact official
    # art eventually, even after its catalogue rows are merged to main.
    for n,source in requested_sources:add_source(n,source)
    for n,source in pending_new:add_source(n,source)
else:
    for n,source in requested_sources:add_source(n,source)
for n in missing:
    if n not in groups:
        print('SKIP no canonical official URL:',n,flush=True);continue
    def key(x):
        _,c=x; rarity=c.get('rarity','')
        product=c.get('sourceProduct',c.get('series','')).lower()
        return (product!=n.split('-')[0],PRIORITY.index(rarity) if rarity in PRIORITY else len(PRIORITY),c['officialImage'])
    _,c=min(groups[n],key=key)
    add_source(n,c['officialImage'])
    if len(selected)>=args.limit:break
if args.auto and len(selected)<args.limit:
    # Leftovers from an earlier bounded run are picked up even when the next
    # official catalog snapshot has no new cards. Newer products first.
    # Finish incomplete sibling sets first. A small exact-print group can now
    # reach full coverage instead of spending months adding one art per number.
    def group_order(n):
        sources={c['officialImage'] for _,c in groups[n]}
        remaining=sum((n,source) not in seen_sources for source in sources)
        return (not n.startswith('hbp10-'),remaining,n)
    for n in sorted(groups,key=group_order):
        for source in sorted({c['officialImage'] for _,c in groups[n]}):add_source(n,source)
        if len(selected)>=args.limit:break
if host_not_before>now:
    print(f'Official image host is in backoff until Unix {host_not_before}; zero requests.',flush=True)
if args.dry_run:
    print(json.dumps(selected,indent=2));sys.exit(0)
def download(ref):
    if not URL.fullmatch(ref['source']):raise ValueError('not official canonical image URL')
    # No retry on HTTP errors (incl 403/429); stop additional batches.
    opener=urllib.request.build_opener(NoRedirect())
    req=urllib.request.Request(ref['source'],headers={'User-Agent':'HoloHunterCatalog/1.0 (+https://holohunter.dicoge.com/)','Accept':'image/png,image/jpeg'})
    with opener.open(req,timeout=12) as rsp:
        if rsp.status!=200 or rsp.geturl()!=ref['source']:
            raise ValueError(f'unexpected HTTP response {rsp.status}')
        mime=rsp.headers.get_content_type()
        if mime not in ('image/png','image/jpeg'):
            raise ValueError(f'unexpected response content type {mime}')
        n=rsp.headers.get('Content-Length')
        if n and int(n)>MAX_BYTES:raise ValueError(f'oversize declared image {n}')
        data=rsp.read(MAX_BYTES+1)
        if len(data)>MAX_BYTES:raise ValueError('oversize image body')
    sig=grid(data)
    return {**ref,'sha256':hashlib.sha256(data).hexdigest(),'grid':sig},len(data)
def stage():
    args.output.parent.mkdir(parents=True,exist_ok=True)
    tmp=args.output.with_suffix('.tmp')
    tmp.write_text(json.dumps(staged,indent=2)+'\n')
    tmp.replace(args.output)
    if args.queue_output:
        completed={(r['number'].lower(),r['source']) for r in staged}
        pending=[{'number':groups[n][0][1]['cardNumber'],'source':source} for n,source in pending_new if (n,source) not in completed]
        args.queue_output.parent.mkdir(parents=True,exist_ok=True)
        queue_tmp=args.queue_output.with_suffix('.tmp')
        queue_tmp.write_text(json.dumps({'version':1,'pending':pending,**({'hostNotBefore':host_not_before} if host_not_before>now else {}),'retry':[{'source':source,**meta} for source,meta in sorted(retry.items()) if not any(s==source for _,s in completed)]},separators=(',',':'))+'\n')
        queue_tmp.replace(args.queue_output)
stage()
ok=0; total_bytes=0; failure=None
with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
    for i in range(0,len(selected),2):
        pair=selected[i:i+2]
        futures=[pool.submit(download,r) for r in pair]
        for ref,f in zip(pair,futures):
            try:
                r,n=f.result();staged.append(r);retry.pop(ref['source'],None);ok+=1;total_bytes+=n
                print('OK',ok,'/',len(selected),r['number'],n,r['sha256'][:12],flush=True)
            except Exception as e:
                failure=(ref['number'],str(e))
                if args.auto:
                    attempts=min(12,retry.get(ref['source'],{}).get('attempts',0)+1)
                    delay=min(7*86400,86400*(2**min(attempts,3)))
                    if isinstance(e,urllib.error.HTTPError) and e.code in (401,403,429,451):
                        delay=7*86400
                        # Respect publisher-wide refusals/rate limits across subsequent runs,
                        # not only this URL. Longer numeric Retry-After is honored.
                        after=e.headers.get('Retry-After','') if e.headers else ''
                        if after.isdigit():delay=max(delay,int(after))
                        host_not_before=int(time.time())+delay
                    retry[ref['source']]={'attempts':attempts,'notBefore':int(time.time())+delay}
                print('STOP',ref['number'],e,flush=True)
        stage()
        if failure:break
        time.sleep(.85)
print(f'Staged {ok}/{len(selected)} exact official image refs, transferred {total_bytes} bytes; output {args.output}',flush=True)
if failure: sys.exit(2)
