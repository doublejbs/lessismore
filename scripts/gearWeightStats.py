# 일본어 장비 무게 페이지의 중앙값 집계(docs/landing/JapanGearWeightSpec.md). 입력: {카테고리: [장비]} JSON
import json,re,statistics as st,sys
from collections import defaultdict,Counter
H=json.load(open(sys.argv[1]))
co=lambda s:re.sub(r'[^a-z0-9]','',str(s or '').lower())
JP='montbell yamatomichi araitent isuka nanga finetrack mammut evernew soto primus snowpeak nemo msr thermarest seatosummit osprey gregory deuter bigagnes blackdiamond mysteryranch arcteryx thenorthface millet karrimor exped lowealpine helinox jetboil durstongear hmg gossamergear zpacks granitegear marmot mountainhardwear rab hilleberg fjallraven klattermusen bach locusgear heritage'.split()
BAD={'tent':r'cabin|shelter|beta light|fly|inner|foot ?print|ground|pole|stake|peg|vestib|snow|sack|repair|part|tarp|shelter bag|sheet|body|canopy|room|table|porch|cover|awning|liner|플라이|이너|그라운드|풋프린트|폴|펙|フライ|インナー|本体|シート|ポール|スタッフ|バッグ|hoop|kit\b|guy|rope|garage|loft|carpet|mat\b|screen|wall|extension|skirt',
'backpack':r'cover|rain|belt|pocket|strap|liner|frame|pouch|holder|lid|hood|kid|junior|baby|커버|벨트|레인|키즈|カバー|child|coat|vest|bottle|sacoche|wrap|insert|organizer|cube|duffel|tote|sling|waist|hip',
'sleeping_bag':r'liner|cover|sack|kid|junior|baby|blanket|라이너|커버|키즈|シーツ|カバー|ライナー|quilt|stuff|pillow|pants|half|doll|poncho|foot|strap|wear|hood\b|퀼트|child|compression|double|2p|2인',
'mat':r'pillow|pump|kit|repair|strap|sheet|cover|seat|chair|sit|sack|kid|double|2p|valve|coupl|커버|시트|방석|베개|cushion|lounge|테이프|baby|dog|pad ?bag|tape|sofa|insert|coupler'}
R={'tent':(500,6000),'backpack':(200,3500),'sleeping_bag':(250,3000),'mat':(80,2500)}
nm=lambda h:' '.join(str(h.get(k) or '') for k in('name','nameKorean','nameJapanese'))
def prods(c,jp=False):
    g=defaultdict(list)
    for h in H[c]:
        n=nm(h).lower();w=h['weight']
        if h.get('isCustom') or re.search(BAD[c],n) or not R[c][0]<=w<=R[c][1]: continue
        if jp and co(h['company']) not in JP: continue
        base=str(h.get('groupId') or '') or co(h['company'])+'|'+re.sub(r'\b(xs|s|m|l|xl|short|regular|long|wide|small|medium|large|women.?s|men.?s|w|r|reg)\b|[^a-z0-9.]',' ',str(h.get('name') or h.get('nameKorean')).lower()).strip()
        g[re.sub(r'\s+',' ',base)].append(h)
    r=[(st.median(x['weight'] for x in v),v[0]['company'],nm(v[0])) for v in g.values()]
    # 회사 표기만 다른 같은 제품 합치기: 회사+이름 토큰 집합
    d=defaultdict(list)
    for x in r:
        t=re.sub(r'\b(tent|sleeping|bag|backpack|pack|mat|pad|ultralight|backpacking|person|osmo|for|with|the)\b',' ',re.sub(r'[^a-z0-9.# ]','',x[2].lower().replace('u.l.','ul')))
        t=re.sub(r'(\d)\s?-?(p|l)\b',r'\1',t); d[co(x[1])+'|'+' '.join(sorted(set(t.split())))].append(x)
    return [(st.median(x[0] for x in v),v[0][1],v[0][2]) for v in d.values()]
def pct(v,p):
    v=sorted(v);k=(len(v)-1)*p;f=int(k);c=min(f+1,len(v)-1);return round(v[f]+(v[c]-v[f])*(k-f))
def show(l,v):
    w=[x[0] for x in v]
    if len(w)<5: print(l,'n',len(w));return
    print(f'{l:26} n={len(w):4} brands={len({co(x[1]) for x in v}):3} p25/50/75',[pct(w,p) for p in(.25,.5,.75)])
P=lambda k:(lambda x:re.search(rf'(?<![\d.]){k}\s?-?(p\b|person|인|人|man\b)',x[2].lower()) or (co(x[1])in('montbell','araitent','finetrack') and re.search(rf'(stellaridge|airraiz|kamina ?dome|chronos|u\.?l\.? ?dome|moonlight|raiz|x-?trek|hexa|dome|tent|elemental)[a-z .]*{k}\b',x[2].lower())))
def L(x):
    m=re.search(r'(?<![\d.])(\d{2,3})\s?(\+\s?\d+\s?)?(l\b|liter|ℓ)',x[2].lower()) or re.search(r'(?:pack|spine|exos|eja|lithium|baltoro|deva|focal|facet|paragon|maven|zulu|jade|stratos|kestrel|ether|atmos|aura)\s(\d{2})\b',x[2].lower());return int(m[1]) if m else None

for jp in(False,True):
    print('== ','日本' if jp else '全体')
    for k in(1,2): show(f'tent {k}P',[x for x in prods('tent',jp) if P(k)(x)])
    B=prods('backpack',jp)
    for a,b in((20,34),(35,49),(50,70)): show(f'pack {a}-{b}',[x for x in B if L(x) and a<=L(x)<=b])
    show('sleeping_bag',prods('sleeping_bag',jp)); show('mat',prods('mat',jp))
