import cv2,pytesseract,re
# Overlay-Boxen (Original 2032px breit)
ROWS=[(66,98),(104,136)]
BOX={'L_name':(0,195),'L_ges':(374,406),'R_ges':(1622,1662),'R_name':(1850,2032)}
def ocr(img,digits=False):
    g=cv2.cvtColor(img,cv2.COLOR_BGR2GRAY); g=cv2.resize(g,None,fx=3,fy=3,interpolation=cv2.INTER_CUBIC)
    _,b=cv2.threshold(g,0,255,cv2.THRESH_BINARY_INV+cv2.THRESH_OTSU)
    cfg='--psm 7'+(' -c tessedit_char_whitelist=0123456789' if digits else '')
    return pytesseract.image_to_string(b,config=cfg).strip()
def read_players(frame):
    out=[]
    for team in 'LR':
        for y0,y1 in ROWS:
            name=ocr(frame[y0:y1,slice(*BOX[team+'_name'])])
            name=re.sub(r'^\(\d\)\s*','',name); name=re.sub(r'\s*\(\d\)$','',name)
            ges=ocr(frame[y0:y1,slice(*BOX[team+'_ges'])],True)
            out.append({'team':'Heim' if team=='L' else 'Gast','name':name,'gesamt':int(ges) if ges.isdigit() else None})
    return out
