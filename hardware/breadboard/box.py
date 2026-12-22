from manifold3d import Manifold as M, CrossSection as C
import numpy as np, trimesh
from PIL import Image,ImageDraw,ImageFont
W,D,H=94,64,25
wall=2.2
sos=12.4
usb_width=30
def block(x,y,z,w,d,h,r=0):
    p=C.square((w-2*r,d-2*r),True)
    if r:p=p.offset(r, quality=48)
    return p.extrude(h).translate((x,y,z))
def hole(x,y,z,d,h):
    return M.cylinder(h,d/2,quality=64).translate((x,y,z))
def shell(z,h,t=0):return block(W/2,D/2,z,W-2*t,D-2*t,h,7-t)
def export(s,name):
    v=s.to_mesh()
    t=trimesh.Trimesh(v.vert_properties[:,:3],v.tri_verts,process=False)
    assert t.is_volume and t.euler_number<=2 and s.status().name=='NoError' and len(s.decompose())==1
    print(name,t.extents,t.volume)
    t.export(name+'.stl')
    assert trimesh.load(name+'.stl').is_volume
def build(name,L,B,height=51):
    global W,D
    W,D=L+26,B+8
    x0=W/2
    base=shell(0,height)-shell(2.2,height,2.2)
    lid=shell(0,2.6)
    for x in (6,W-6):
        for y in (6,D-6):
            base+=hole(x,y,0,9,height)
            base-=hole(x,y,height-13,2.5,15)
            lid-=hole(x,y,-1,3.5,6)
    for x in (11.4,W-11.4):
        for y in (15,D-15):base+=block(x,y,0,2,7,7,.6)
    for y in (2.6,D-2.6):
        for x in (x0-25,x0+25):base+=block(x,y,0,12,1.6,7,.5)
    for x in (0,W):
        base-=block(x,D/2,10,8,38,height)
    for i in range(-3,4):
        for x in (23,W-23):
            lid-=block(x,D/2+i*4,-1,21-abs(i)*2,2,6,.95)
    lid-=hole(x0,16,-1,sos,6)
    lid-=hole(x0+15,16,-1,3.4,6)
    pts=[(x0-19,40),(x0-9,40),(x0-5,47),(x0+1,31),(x0+6,44),(x0+10,40),(x0+19,40)]
    for a,b in zip(pts,pts[1:]):
        lid-=(hole(*a,-1,1.6,1.6)+hole(*b,-1,1.6,1.6)).hull()
    export(base,name+'-Base')
    export(lid,name+'-Lid')
    test=base ^ block(x0,D/2,0,W+1,D+1,6)
    test-=block(x0,D/2,-1,W-32,D-18,10,4)
    export(test,name+'-Fit')
    return base,lid
pairs=[build('400',83,55),build('830',165,55)]
