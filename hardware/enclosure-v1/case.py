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
base=shell(0,H)-shell(wall,H,wall)
lid=shell(0,2.4)
for x in (6, W-6):
    for y in (6,D-6):
        base+=hole(x,y,0,9,H)
        base-=hole(x,y,H-12,2.5,14)
        lid-=hole(x,y,-1,3.5,5)
for y in (-3,D+3):
    base+=block(W/2,y,0,32,10,4,3)
    base-=block(W/2,y+(-.5 if y<0 else .5),-1,24,4,6,1.5)
base-=block(0,43,3,8,usb_width,11)
base-=block(47,16,-1,11,9,6,2)
# Optical breakout alignment rails
for x in (35,59):base+=block(x,16,0,2,18,4)
lid-=hole(78,18,-1,sos,5)
for i in range(-2,3):
    lid-=block(80,44+i*3,-1,15-2*abs(i),1.8,5,.85)
lid-=hole(78,31,-1,3.3,5)
# Recessed pulse trace on exterior (printed face down)
for a,b in zip([(15,34),(26,34),(30,41),(36,24),(41,37),(45,34)],[(26,34),(30,41),(36,24),(41,37),(45,34),(60,34)]):
    lid-=(hole(*a,-1,1.6,1.6)+hole(*b,-1,1.6,1.6)).hull()
def export(s,name):
    v=s.to_mesh()
    t=trimesh.Trimesh(v.vert_properties[:,:3],v.tri_verts,process=False)
    assert t.is_volume and t.euler_number<=2 and s.status().name=='NoError' and len(s.decompose())==1
    print(name,t.extents,t.volume)
    t.export(name+'.stl')
    assert trimesh.load(name+'.stl').is_volume
export(base,'Base')
export(lid,'Lid')
export(base ^ block(47,32,0,130,110,3.6),'FitCheck')
