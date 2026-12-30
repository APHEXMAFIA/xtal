# Run from any folder: python3 tools/logo.py writes src/logo.h.
# Turns the XTAL logo's path (app/icon.svg) into art for the screen: a lit 3D block, seen a little
# from the side, in the eight greys of ui.cpp (0 paper, 7 ink) with ordered dither, 4 bits per pixel.
import math, pathlib
def path(d):
    import re
    t=re.findall(r'[MLHVQZ]|-?\d+\.?\d*',d); i=0; subs=[]; cur=None; c='M'; pts=[]
    while i<len(t):
        if t[i].isalpha():
            c=t[i]; i+=1
            if c=='Z': subs.append(pts); pts=[]; c='M'; continue
        if c in'ML': x,y=float(t[i]),float(t[i+1]); i+=2; pts.append((x,y)); c='L'
        elif c=='H': pts.append((float(t[i]),pts[-1][1])); i+=1
        elif c=='V': pts.append((pts[-1][0],float(t[i]))); i+=1
        elif c=='Q':
            a,b,x,y=map(float,t[i:i+4]); i+=4; x0,y0=pts[-1]
            for k in range(1,9):
                u=k/8; pts.append(((1-u)**2*x0+2*u*(1-u)*a+u*u*x,(1-u)**2*y0+2*u*(1-u)*b+u*u*y))
    return subs
HEX=path("M47 5Q50 3 53 5L90 27Q93 29 93 33V72Q93 76 90 78L53 97Q50 99 47 97L10 77Q7 75 7 72V32Q7 28 10 26Z")[0]
X=path("M17 28Q16 27 18 27H34Q35 27 36 28L56 50 36 71Q35 73 33 73H18Q16 73 17 71L37 50Z M52 39 63 28Q64 27 66 27H83Q85 27 84 29L63 50Z M63 50 84 71Q85 73 83 73H65Q64 73 63 72L52 61Z")

def polygon_mask(ps):
    m=[bytearray(N) for _ in range(N)]
    for p in ps:
        for j in range(N):
            y=(j+.5)/R; xs=[]
            for i in range(len(p)):
                (x0,y0),(x1,y1)=p[i-1],p[i]
                if (y0>y)!=(y1>y): xs.append(x0+(x1-x0)*(y-y0)/(y1-y0))
            xs.sort()
            for a,b in zip(xs[::2],xs[1::2]):
                for i in range(max(0,round(a*R)),min(N,round(b*R))): m[j][i]=1
    return m
def edges(p):
    out=[]
    for i in range(len(p)):
        (x0,y0),(x1,y1)=p[i-1],p[i]; L=math.hypot(x1-x0,y1-y0)
        if L>1e-6: out.append((x0,y0,x1,y1,(y1-y0)/L,-(x1-x0)/L))
    return out
R=5; N=100*R                                    # the masks: points per logo unit
HEX=[(x,y-2) for x,y in HEX]
HE=edges(HEX); XE=[e for p in X for e in edges(p)]
def hexdist(x,y): return max(((x-e[0])*e[4]+(y-e[1])*e[5],e[4],e[5]) for e in HE)   # convex, clockwise: below 0 is inside
def nearest(x,y):                               # distance to the X's outline, and which way that side faces
    best=(1e9,0,0)
    for x0,y0,x1,y1,nx,ny in XE:
        dx,dy=x1-x0,y1-y0; t=max(0,min(1,((x-x0)*dx+(y-y0)*dy)/(dx*dx+dy*dy)))
        best=min(best,(math.hypot(x-x0-t*dx,y-y0-t*dy),nx,ny))
    return best
xm=polygon_mask(X)
hd=[[hexdist((i+.5)/R,(j+.5)/R)[0] for i in range(N)] for j in range(N)]
B=[[0,8,2,10],[12,4,14,6],[3,11,1,9],[15,7,13,5]]
YAW,PITCH=math.radians(21),math.radians(9)
cy,sy,cp,sp=math.cos(YAW),math.sin(YAW),math.cos(PITCH),math.sin(PITCH)
def light(nx,ny): return max(0,min(1,.5-.42*nx-.42*ny))   # from the upper left
def make(h,depth,lift,ring,dither,big=True):
    """h: height in pixels; depth of the block, height of the raised parts and width of the rim in logo units"""
    def project(x,y,z):
        x-=50; y-=49; return x*cy+z*sy, y*cp+(z*cy-x*sy)*sp
    pts=[project(x,y,z) for x,y in HEX for z in(-lift,depth)]
    pad=2.6; l=min(p[0] for p in pts)-pad; r=max(p[0] for p in pts)+pad; t=min(p[1] for p in pts)-pad; b=max(p[1] for p in pts)+pad
    k=h/(b-t); w=math.ceil((r-l)*k); step=.4
    def sample(sx,sy_):
        z=-lift; first=True; top=None
        while z<=depth:
            x=(sx-z*sy)/cy; y=(sy_-(z*cy-x*sy)*sp)/cp; x+=50; y+=49
            i,j=int(x*R),int(y*R)
            if 0<=i<N and 0<=j<N:
                d=hd[j][i]; isx=z<=0 and xm[j][i]; rim=abs(d)<=ring; body=z>=0 and d<=ring
                if isx or rim or body:
                    if first or (body and not rim and not isx and z<step):       # a flat front
                        if isx:
                            e,nx,ny=nearest(x,y)
                            if e<1.5: return 1, 7-6.2*max(0,light(nx,ny)-.5)*2       # the lit edge
                            return 1, 7-3.0*math.exp(-((x+y-72)/12)**2) if big else 7
                        if rim:
                            return 2, 7-3.2*math.exp(-((x+y-52)/12)**2)
                        shade=1.5*max(0,min(1,(x+y-96)/60)) if big else 0
                        ii,jj=int((x-3.2)*R),int((y-3.6)*R)
                        if 0<=ii<N and 0<=jj<N and xm[jj][ii]: shade+=1.8
                        return 3, shade
                    if isx:
                        _,nx,ny=nearest(x,y); return 4, 5.6-3.4*light(nx,ny)
                    _,nx,ny=hexdist(x,y)
                    if d<0: nx,ny=-nx,-ny
                    if d<0: return 5, 4.6-3.2*light(nx,ny)
                    return 6+round(math.atan2(ny,nx)*2), 5.6-5.0*light(nx,ny)+1.6*z/depth
            z+=step; first=False
        return 0,0
    g=[]
    for j in range(h):
        row=[]
        for i in range(w):
            ss=[sample(l+(i+(a+.5)/4)/k,t+(j+(c+.5)/4)/k) for a in range(4) for c in range(4)]
            v=sum(s[1] for s in ss)/16
            if len({s[0] for s in ss})>1: q=round(v)                       # an edge: smooth
            elif v>6.6: q=7
            else: q=int(v/dither+(B[j%4][i%4]+.5)/16)*dither               # a face: dithered
            row.append(max(0,min(7,q)))
        g.append(row)
    while not any(g[0]): g.pop(0)
    while not any(g[-1]): g.pop()
    while not any(r[0] for r in g): g=[r[1:] for r in g]
    while not any(r[-1] for r in g): g=[r[:-1] for r in g]
    return g
def emit(name,g):
    out=[]
    for r in g:
        r=r+[0]*(len(r)%2); out+=[r[i]<<4|r[i+1] for i in range(0,len(r),2)]
    s=f"constexpr int {name}Width = {len(g[0])}, {name}Height = {len(g)};\nconstexpr uint8_t {name}[] = {{\n"
    for i in range(0,len(out),19): s+="    "+", ".join(f"0x{v:02X}" for v in out[i:i+19])+",\n"
    return s+"};\n"
small=make(37,14,1.2,3.0,1,False); mid=make(54,18,4,2.6,2); wide=make(98,20,5,2.5,2); big=make(130,20,5,2.5,2)
HEAD='''// The XTAL logo as a lit 3D block with ordered dither, one size per use, 4 bits per pixel: the steps 0 to 7 of kRgb
// in ui.cpp. Made from app/icon.svg by tools/logo.py.
#pragma once

#include <cstdint>

namespace xtal {

'''
art = "\n".join(emit(n,g) for n,g in(('kSmallLogo',small),('kMediumLogo',mid),('kWideLogo',wide),('kLargeLogo',big)))
(pathlib.Path(__file__).parent.parent/'src/logo.h').write_text(HEAD+art+"\n}  // namespace xtal\n")
