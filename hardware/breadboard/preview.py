from box import *
A=np.full((1500,2400,3),248,np.uint8)
Z=np.full(A.shape[:2],-1e6)
R=np.array([[.866,-.5,0],[-.35,-.606,-.714],[.357,.618,-.7]])
R[2]*=-1
def draw(s,c,ox,oy,scale):
    m=s.to_mesh()
    v=(m.vert_properties[:,:3]@R.T)*scale+[ox,oy,0]
    for p,q,r in v[m.tri_verts]:
        u,t=q-p,r-p
        n=np.cross(u,t)
        if n[2]>=-1e-7:continue
        a,b=np.floor(np.minimum(np.minimum(p,q),r)[:2]).astype(int)
        i,j=np.ceil(np.maximum(np.maximum(p,q),r)[:2]).astype(int)
        Y,X=np.ogrid[b:j+1,a:i+1]
        x,y=X-p[0],Y-p[1]
        l=(x*t[1]-y*t[0])/n[2]
        h=(y*u[0]-x*u[1])/n[2]
        z=p[2]+l*u[2]+h*t[2]
        d=Z[b:j+1,a:i+1]
        k=(l>=-1e-6)&(h>=-1e-6)&(l+h<=1.000001)&(z>d)
        d[k]=z[k]
        A[b:j+1,a:i+1][k]=np.clip(np.array(c)*(.76+.36*np.dot(n/np.linalg.norm(n),[.45,.8,-.45])),0,255)
for i,(base,lid) in enumerate(pairs):
    y=755+i*690
    scale=[5.3,3.95][i]
    draw(base,[45,89,127],490,y,scale)
    draw(lid.mirror((0,0,1)).translate((0,0,2.6)),[31,161,161],1510,y-100,scale)
im=Image.fromarray(A)
d=ImageDraw.Draw(im)
for y,t in [(35,'HealthGuard AI    /    Breadboard 400    •    109 × 63 × 53,6 mm'),(785,'HealthGuard AI    /    Breadboard 830    •    191 × 63 × 53,6 mm')]:
    d.text((70,y),t,font=ImageFont.truetype('/System/Library/Fonts/Supplemental/Arial Bold.ttf',48),fill='#163957')
im.save('preview.png')
im.resize((800,500)).save('/tmp/boxcheck.png')
