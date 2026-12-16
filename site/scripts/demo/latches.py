from pathlib import Path
import os
import numpy as np, json, trimesh
from embreex import rtcore_scene
from embreex.mesh_construction import TriangleMesh
p=Path(os.environ['DATUM_ROOT'])/'site/public/samples/stealthburner-cw2'
s=json.loads((p/'scene.json').read_text()); f=(p/'geometry.bin').read_bytes()
parts=[]
for i,o in [(99,s['base'][16]),(19,s['head'][19])]:
 m=s['meshes'][o['g']]
 v=np.frombuffer(f,np.float32,m['v']*3,m['po']).reshape(-1,3);t=np.array(o['m']).reshape(3,4);v=v@t[:,:3].T+t[:,3]
 idx=np.frombuffer(f,np.uint16 if m['u16'] else np.uint32,m['i'],m['io']).reshape(-1,3)
 if i in (2,6): continue
 if i==99:v+=np.array([-126.89982240894788,-130.89951114310574,-60.7999771883064])
 mesh=trimesh.Trimesh(v,idx)
 mesh.update_faces(mesh.nondegenerate_faces())
 mesh=trimesh.graph.smooth_shade(mesh,angle=np.radians(40))
 parts.append((i,mesh))


with open('latches.bin','wb') as out:
 for i,m in parts:
  scene=rtcore_scene.EmbreeScene()
  geom=TriangleMesh(scene,m.triangles.astype("f"))
  v=m.vertices;n=m.vertex_normals
  oc=np.zeros(len(v)); tot=oc.copy()
  for j in range(96):
   z=(j+.5)/48-1;r=np.sqrt(1-z*z)
   d=np.array([r*np.sin(j*2.39996),r*np.cos(j*2.39996),z]); nd=(n@d).clip(0,1)
   hits=scene.run((v+n*.03).astype('f'),np.tile(d,(len(v),1)).astype('f'),dists=np.full(len(v),13,'f'))
   oc+=(hits<0)*nd;tot+=nd
  ao=np.clip(oc/tot,.08,1)
  pack=np.column_stack([v,n,ao])
  np.array([i,len(v),len(m.faces)],'i').tofile(out)
  pack.astype('f').tofile(out);m.faces.astype('i').tofile(out)
  print(i,len(v),ao.mean(),flush=True)
