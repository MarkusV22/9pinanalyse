import numpy as np,cv2
def binar(c,shear=0.2,up=4,frac=0.5):
    c=c.astype(np.float32)
    s=c[:,:,1].copy()
    s[(c[:,:,2]-c[:,:,1])>25]=0          # Orange/Rot ausblenden
    s[(c[:,:,0]>c[:,:,1]-5)&(c[:,:,2]>c[:,:,1]-5)]*=0.4   # Grau/Weiß abschwächen
    s=cv2.resize(s,None,fx=up,fy=up,interpolation=cv2.INTER_CUBIC)
    bg=cv2.blur(cv2.erode(s,np.ones((21,21))),(21,21)); s=s-bg
    h,w=s.shape; M=np.float32([[1,shear,-shear*h/2],[0,1,0]]); s=cv2.warpAffine(s,M,(w,h),borderMode=cv2.BORDER_REPLICATE)
    hi=np.percentile(s,99)
    if hi<15: return None
    return (s>frac*hi).astype(np.uint8)
