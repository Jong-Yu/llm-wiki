# 모든 짝을 숫자로 비교: 같은 글자(종류+글자)로 맞춘 요소의 크기·여백·글자·색, 같은 글자의 글자 모양
import json,os,sys,collections
S=os.environ.get('DESIGN_COMPARE_DIR') or sys.exit('DESIGN_COMPARE_DIR 를 작업 폴더로 지정하세요')
pairs=[x.split('=') for x in open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'map.txt')).read().split() if '=' in x]
appdir=sys.argv[1]
out={}
CAP=160
KEYS=['bg','color','bw','radius','pad','fs','fw','shadow']
import re
def oklab_rgb(m):
    # Tailwind 4의 투명도 섞기(color-mix in oklab)는 같은 색을 oklab()으로 돌려주므로 rgb로 바꿔 비교합니다.
    L,a,b=float(m.group(1)),float(m.group(2)),float(m.group(3)); al=m.group(4)
    l_,m_,s_=L+0.3963377774*a+0.2158037573*b,L-0.1055613458*a-0.0638541728*b,L-0.0894841775*a-1.2914855480*b
    l,mm,s=l_**3,m_**3,s_**3
    lin=(4.0767416621*l-3.3077115913*mm+0.2309699292*s,-1.2684380046*l+2.6097574011*mm-0.3413193965*s,-0.0041960863*l-0.7034186147*mm+1.7076147010*s)
    c=[round(255*(1.055*max(x,0)**(1/2.4)-0.055 if x>0.0031308 else 12.92*x)) for x in lin]
    return f'rgba({c[0]}, {c[1]}, {c[2]}, {al.strip()})' if al else f'rgb({c[0]}, {c[1]}, {c[2]})'
def norm(v):
    if not isinstance(v,str): return v
    v=re.sub(r'oklab\(([-\d.e]+) ([-\d.e]+) ([-\d.e]+)(?: / ([\d.]+))?\)',oklab_rgb,v)
    v=v.replace('1.67772e+07px','9999px')
    parts=[x.strip() for x in re.split(r',(?![^(]*\))',v) if x.strip() and not x.strip().startswith('rgba(0, 0, 0, 0)')]
    return ', '.join(parts) if parts else 'none'
for did,aid in pairs:
    dp=f'{S}/ds/el-{did}.json'; ap=f'{S}/{appdir}/{aid}.elements.json'
    if not(os.path.exists(dp) and os.path.exists(ap)): out[did]={'missing':True};continue
    d=json.load(open(dp)); a=json.load(open(ap))
    fx,fy=d['frame']['x'],d['frame']['y']; fw_,fh=d['frame']['width'],d['frame']['height']
    inf=lambda b: b is not None and fx<=b['x']<fx+fw_ and fy<=b['y']<fy+fh
    from collections import defaultdict
    dt=defaultdict(list); at=defaultdict(list)
    for t in d['typography']:
        if inf(t['box']): dt[t['sample']].append((t['key'],t['box']['x']-fx,t['box']['y']-fy))
    for t in a['typography']:
        if t['box'] is None: continue
        at[t['sample']].append((t['key'],t['box']['x'],t['box']['y']))
    typo=[]
    for s_,L in dt.items():
        if s_ not in at: continue
        for k,x,y in L:
            k2,qx,qy=min(at[s_],key=lambda q:(q[1]-x*1280/1296)**2+(q[2]-y)**2)
            if (qx-x*1280/1296)**2+(qy-y)**2>CAP**2: continue
            k1=k.split('|');k2=k2.split('|')
            if k1[0]!=k2[0] or k1[1]!=k2[1] or k1[3]!=k2[3]: typo.append(f'글자 “{s_[:16]}” {k1[0]}/{k1[1]}/{k1[3]} → {k2[0]}/{k2[1]}/{k2[3]}')
    di=defaultdict(list); ai=defaultdict(list)
    for i in d['items']:
        if inf(i['box']): di[(i['kind'],i['text'] or i['label'])].append(dict(i,_x=i['box']['x']-fx,_y=i['box']['y']-fy))
    for i in a['items']:
        if i['box'] is not None: ai[(i['kind'],i['text'] or i['label'])].append(dict(i,_x=i['box']['x'],_y=i['box']['y']))
    el=[];matched=0;onlyd=[];used=set()
    for k,L in di.items():
      for v in L:
        cap=CAP if k[1] else 6
        cand=[x for x in ai.get(k,[]) if id(x) not in used and (x['_x']-v['_x']*1280/1296)**2+(x['_y']-v['_y'])**2<=cap**2]
        if not cand: onlyd.append(k); continue
        x=min(cand,key=lambda x:(x['_x']-v['_x']*1280/1296)**2+(x['_y']-v['_y'])**2); used.add(id(x))
        matched+=1; diff=[]
        if abs(v['box']['h']-x['box']['h'])>1 and v['box']['h']<600: diff.append(f"높이 {v['box']['h']}→{x['box']['h']}")
        # 마우스 올림·초점 상태인 앱 요소는 바탕·글자색·테두리·그림자가 바뀌므로 그 값은 비교하지 않습니다.
        live=x.get('hover') or x.get('focus')
        for kk in KEYS:
            if kk in ('fs','fw') : continue
            if live and kk in ('bg','color','bw','shadow'): continue
            if kk=='color' and not k[1]: continue
            if norm(v['look'].get(kk))!=norm(x['look'].get(kk)): diff.append(f"{kk} {v['look'].get(kk)}→{x['look'].get(kk)}")
        if diff: el.append(f"{k[0]} “{k[1][:20]}”: "+'; '.join(diff))
    onlyd=[k for k in onlyd if k[0] in('button','link','tab','badge','notice','input','select','checkbox','heading')]
    onlya=[k for k,L in ai.items() for x in L if id(x) not in used and k[0] in('button','tab','badge','notice','input','select','checkbox','heading')]
    out[did]={'app':aid,'typo':typo,'el':el,'matched':matched,'onlyDesign':[f'{a} “{b[:24]}”' for a,b in onlyd],'onlyApp':[f'{a} “{b[:24]}”' for a,b in onlya]}
json.dump(out,open(f'{S}/rj/num-{appdir}.json','w'),ensure_ascii=False,indent=1)
c=collections.Counter()
for k,v in out.items():
    if v.get('missing'): c['missing']+=1;continue
    c['typo>0']+= bool(v['typo']); c['el>0']+=bool(v['el'])
print(len(out),c)
