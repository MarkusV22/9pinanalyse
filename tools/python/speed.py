import numpy as np,cv2
from cells import CELLS
from prep import binar
SEG={(1,1,1,1,1,1,0):'0',(0,1,1,0,0,0,0):'1',(1,1,0,1,1,0,1):'2',(1,1,1,1,0,0,1):'3',(0,1,1,0,0,1,1):'4',
     (1,0,1,1,0,1,1):'5',(1,0,1,1,1,1,1):'6',(1,1,1,0,0,0,0):'7',(1,1,1,1,1,1,1):'8',(1,1,1,1,0,1,1):'9',
     (0,0,0,0,0,0,0):''}
PTS=[(.5,.07),(.86,.29),(.86,.71),(.5,.93),(.14,.71),(.14,.29),(.5,.5)]
# Zellen im entzerrten 4x-Bild des Zeit/Geschwindigkeitsfelds (Kalibrierung Bahnprofil Neunkirchen)
GEO={1:dict(y=(22,100),x=[(20,72),(76,118),(122,166)]),
     2:dict(y=(24,98),x=[(18,68),(72,114),(120,166)]),
     3:dict(y=(28,100),x=[(22,70),(76,118),(122,166)]),
     4:dict(y=(24,102),x=[(12,58),(60,108),(110,146)])}
def field_crop(img,lane,ox=410,oy=195):
    L=CELLS[lane]; y0,y1=L['y_top']; x0=L['zeit'][0][0]-6; x1=L['zeit'][2][1]+4
    return img[y0-oy-4:y1-oy+4,x0-ox:x1-ox]
import json,os
CG={int(k):v for k,v in json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'geo_fit.json'))).items()}
ALLOWED=[set(['','1','2','3','4','5']),set('0123456789'),set('0123456789')]
def read_speed(avg,lane):
    b=binar(field_crop(avg,lane))
    if b is None: return None,99
    out='';err=0
    for ci,(xa,xb,ya,yb) in enumerate(CG[lane]):
        w=xb-xa;h=yb-ya;pat=[]
        for px,py in PTS:
            cx=int(xa+px*w);cy=int(ya+py*h)
            pat.append(1 if b[max(0,cy-4):cy+5,max(0,cx-4):cx+5].mean()>0.45 else 0)
        cand=[p for p in SEG if SEG[p] in ALLOWED[ci]]
        best=min(cand,key=lambda p:sum(u!=v for u,v in zip(p,pat)))
        err+=sum(u!=v for u,v in zip(best,pat)); out+=SEG[best]
    if len(out)<2: return None,err
    return float(out[:-1]+'.'+out[-1]),err
