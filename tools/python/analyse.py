"""Kegel-Livestream-Analyse – Bahnprofil Neunkirchen (Prototyp)
Aufruf: python3 analyse.py VIDEO [--out wuerfe.csv]
Liest pro Wurf: Bahn, Spieler, gefallene Kegel (Kegelbild), Anzahl, Neuner, Geschwindigkeit.
"""
import subprocess,sys,json,csv,itertools,argparse
from collections import Counter
import numpy as np,cv2
from speed import read_speed
from overlay import read_players

W,H=2032,1148; FPS=10
# Kegelbild-Lichter je Bahn: Kegel 1..9 + Licht 'Bahn bereit'
DOTS={1:[(527,335),(492,318),(561,319),(456,301),(525,301),(593,301),(489,283),(558,284),(522,266),(597,347)],
      2:[(851,339),(817,321),(885,322),(782,303),(851,305),(919,306),(816,286),(884,288),(850,270),(920,350)],
      3:[(1166,343),(1132,325),(1200,326),(1098,308),(1167,308),(1235,309),(1133,291),(1202,292),(1168,274),(1233,354)],
      4:[(1487,346),(1455,329),(1522,329),(1422,311),(1490,312),(1558,313),(1458,294),(1526,294),(1493,277),(1553,357)]}
KEGEL={1:'Vorderkegel',2:'halb links vorne',3:'halb rechts vorne',4:'linke Ecke',5:'König',
       6:'rechte Ecke',7:'halb links hinten',8:'halb rechts hinten',9:'Hinterkegel'}
LIT=160

def frames(path):
    p=subprocess.Popen(['ffmpeg','-v','error','-i',path,'-vf',f'fps={FPS},scale={W}:{H}','-f','rawvideo','-pix_fmt','bgr24','-'],stdout=subprocess.PIPE)
    n=W*H*3;i=0
    while True:
        b=p.stdout.read(n)
        if len(b)<n: break
        yield i/FPS,np.frombuffer(b,np.uint8).reshape(H,W,3); i+=1

def run(path):
    throws=[];cur={l:None for l in DOTS};pending=[];ov=[];strips=[]
    for t,f in frames(path):
        g=cv2.cvtColor(f,cv2.COLOR_BGR2GRAY)
        strips.append(f[195:249,410:1600].copy()); strips=strips[-40:]
        for l,pts in DOTS.items():
            v=[g[y-2:y+3,x-2:x+3].mean() for x,y in pts]; lit=[x>LIT for x in v[:9]]; ready=v[9]>LIT
            c=cur[l]
            if c is None and any(lit) and not ready:
                c=cur[l]={'bahn':l,'t':t,'fall':set(),'blink':False,'speed_votes':[]}
            if c is not None:
                if ready:
                    c['ende']=t; throws.append(c); cur[l]=None; continue
                n=sum(lit)
                if n==9: c['blink']=True
                if n>=len(c['fall']): c['fall']={i for i,x in enumerate(lit) if x}
                # Geschwindigkeit: 0,5–2,5 s nach Wurfbeginn, je 4 Bilder gemittelt, Mehrheitsentscheid
                dt=t-c['t']
                if 0.8<=dt<=2.6 and round(dt*10)%4==0:
                    a=np.mean(strips[-4:],axis=0); c['speed_votes'].append(read_speed(a,l)[0])
        if int(t*FPS)%(5*FPS)==0:
            ov.append((t,read_players(f)))
    for l,c in cur.items():
        if c: c['ende']=None; throws.append(c)
    throws.sort(key=lambda c:c['t'])
    for c in throws:
        if c['blink']: c['fall']=set(range(9))
        c['kegel']=sorted(i+1 for i in c['fall']); c['anzahl']=len(c['kegel'])
        sv=[v for v in c['speed_votes'] if v is not None]
        c['geschw']=Counter(sv).most_common(1)[0][0] if sv else None
    # Spieler ↔ Bahn: Overlay-Gesamtscore mit Bahn-Kegelsumme abgleichen
    names=sorted({p['name'] for _,ps in ov for p in ps if p['name']})
    score=Counter()
    for t,ps in ov:
        for l in DOTS:
            sums={sum(c['anzahl'] for c in throws if c['bahn']==l and c['ende'] is not None and c['ende']<=t-lag) for lag in (0,3,6)}
            for p in ps:
                if p['gesamt'] is not None and p['gesamt']>0 and p['gesamt'] in sums: score[(l,p['name'])]+=1
    best=max(itertools.permutations(names,4),key=lambda perm:sum(score[(l,n)] for l,n in zip(DOTS,perm))) if len(names)>=4 else []
    lane_player={l:n for l,n in zip(DOTS,best)}
    team={p['name']:p['team'] for _,ps in ov for p in ps}
    cnt=Counter()
    for c in throws:
        cnt[c['bahn']]+=1; c['wurf']=cnt[c['bahn']]
        c['spieler']=lane_player.get(c['bahn']); c['team']=team.get(c['spieler'])
    return throws,lane_player

def fmt_t(s): return '%d:%04.1f'%(s//60,s%60)

if __name__=='__main__':
    ap=argparse.ArgumentParser(); ap.add_argument('video'); ap.add_argument('--out',default='wuerfe.csv'); a=ap.parse_args()
    throws,lp=run(a.video)
    with open(a.out,'w',newline='',encoding='utf-8') as fh:
        w=csv.writer(fh,delimiter=';')
        w.writerow(['Videozeit','Bahn','Spieler','Team','Wurf (ab Videostart)','Kegel','Gefallene Kegel','Neuner','Stehen geblieben','Geschwindigkeit','Vollständig'])
        for c in throws:
            stehen=[k for k in range(1,10) if k not in c['kegel']]
            w.writerow([fmt_t(c['t']),c['bahn'],c['spieler'],c['team'],c['wurf'],c['anzahl'],' '.join(map(str,c['kegel'])),
                        'ja' if c['anzahl']==9 else '', ', '.join(KEGEL[k] for k in stehen),
                        ('%.1f'%c['geschw']).replace('.',',') if c['geschw'] else ('0,0 (keine Messung)' if c['geschw']==0 else ''),'ja' if c['ende'] is not None else 'nein (Video endet)'])
    print(json.dumps(lp,ensure_ascii=False)); print(len(throws),'Würfe ->',a.out)
