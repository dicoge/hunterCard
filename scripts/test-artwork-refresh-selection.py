"""Pure no-network test of the bounded daily source selection and queue."""
import base64,json,pathlib,shutil,subprocess,sys,tempfile
source=pathlib.Path(__file__).with_name('refresh-local-art-grids.py')
def url(n,r):
 return f'https://hololive-official-cardgame.com/wp-content/images/cardlist/{n.split("-")[0]}/{n}_{r}.png'
def card(n,r):
 return {'cardNumber':n,'rarity':r,'series':n.split('-')[0],'officialImage':url(n,r)}
def run(*args,cwd):
 return subprocess.check_output(args,cwd=cwd,text=True,stderr=subprocess.STDOUT)
with tempfile.TemporaryDirectory() as tmp:
 root=pathlib.Path(tmp);(root/'scripts').mkdir();(root/'data').mkdir()
 shutil.copy(source,root/'scripts'/source.name)
 a='hBP10-001';b='hBP10-002';c='hBP10-003'
 base={'cards':{'a_u':card(a,'U'),'b_u':card(b,'U'),'c_u':card(c,'U')}}
 data=root/'data/database.json';data.write_text(json.dumps(base))
 grid=base64.b64encode(bytes([44])*576).decode()
 (root/'data/local-art-robust-index.json').write_text(json.dumps({'version':1,'width':12,'height':16,'entries':[[a,'thumbnail:'+a,grid],[b,'thumbnail:'+b,grid]]}))
 (root/'data/official-art-grid-sample.json').write_text('[]')
 (root/'data/official-art-grid-queue.json').write_text(json.dumps({'version':1,'pending':[{'number':b,'source':url(b,'U')},{'number':'hBP99-099','source':url('hBP99-099','U')}]}))
 run('git','init','-q',cwd=root);run('git','add','data',cwd=root);run('git','-c','user.email=test@example.invalid','-c','user.name=QA','commit','-qm','baseline',cwd=root)
 base['cards']['a_sr']=card(a,'SR');data.write_text(json.dumps(base))
 output=run(sys.executable,'scripts/refresh-local-art-grids.py','--auto','--limit','3','--output',str(root/'stage.json'),'--queue-output',str(root/'queue.json'),'--dry-run',cwd=root)
 selected=json.loads(output[output.index('[\n'):])
 assert [r['source'] for r in selected]==[url(b,'U'),url(a,'SR'),url(c,'U')],selected
 assert not (root/'stage.json').exists() and not (root/'queue.json').exists(),'dry-run writes nothing'
 # On later run, new SR is already present in HEAD but remains explicitly queued.
 run('git','add','data/database.json',cwd=root);run('git','-c','user.email=test@example.invalid','-c','user.name=QA','commit','-qm','catalog published',cwd=root)
 (root/'data/official-art-grid-queue.json').write_text(json.dumps({'version':1,'pending':[{'number':a,'source':url(a,'SR')}]}))
 output=run(sys.executable,'scripts/refresh-local-art-grids.py','--auto','--limit','1','--output',str(root/'stage.json'),'--queue-output',str(root/'queue.json'),'--dry-run',cwd=root)
 selected=json.loads(output[output.index('[\n'):]);assert selected[0]['source']==url(a,'SR')
# A timed-out reference backs off without starving other queued printings.
 (root/'data/official-art-grid-queue.json').write_text(json.dumps({'version':1,'pending':[{'number':a,'source':url(a,'SR')},{'number':b,'source':url(b,'U')}],'retry':[{'source':url(a,'SR'),'attempts':1,'notBefore':9999999999}]}))
 output=run(sys.executable,'scripts/refresh-local-art-grids.py','--auto','--limit','1','--output',str(root/'stage.json'),'--queue-output',str(root/'queue.json'),'--dry-run',cwd=root)
 selected=json.loads(output[output.index('[\n'):]);assert selected[0]['source']==url(b,'U')
 # An explicit priority must not bypass backoff; archive baseline is equivalent to current HEAD.
 output=run(sys.executable,'scripts/refresh-local-art-grids.py','--auto','--catalog-baseline',str(data),'--exact-source',url(a,'SR'),'--limit','1','--output',str(root/'stage.json'),'--queue-output',str(root/'queue.json'),'--dry-run',cwd=root)
 selected=json.loads(output[output.index('[\n'):]);assert selected[0]['source']==url(b,'U')
 # When every number has a generic thumbnail, exact sibling refs remain selectable.
 (root/'data/local-art-robust-index.json').write_text(json.dumps({'version':1,'width':12,'height':16,'entries':[[n,'thumbnail:'+n,grid] for n in (a,b,c)]}))
 (root/'data/official-art-grid-queue.json').write_text(json.dumps({'version':1,'pending':[]}))
 output=run(sys.executable,'scripts/refresh-local-art-grids.py','--auto','--catalog-baseline',str(data),'--limit','4','--output',str(root/'stage.json'),'--dry-run',cwd=root)
 selected=json.loads(output[output.index('[\n'):]);assert len(selected)==4 and {r['source'] for r in selected}=={url(a,'SR'),url(a,'U'),url(b,'U'),url(c,'U')}
 # A publisher-wide refusal/rate limit must survive subsequent runs, including
 # explicit requests for other URLs, rather than swapping URLs to bypass it.
 (root/'data/official-art-grid-queue.json').write_text(json.dumps({'version':1,'pending':[],'hostNotBefore':9999999999}))
 output=run(sys.executable,'scripts/refresh-local-art-grids.py','--auto','--catalog-baseline',str(data),'--exact-source',url(c,'U'),'--limit','4','--output',str(root/'stage.json'),'--dry-run',cwd=root)
 assert json.loads(output.strip().splitlines()[-1])==[] and 'zero requests' in output
print('Artwork refresh selection: prioritizes pending and new exact printings, ignores retired refs, bounded dry run, backlog survives catalogue commit: PASS')
