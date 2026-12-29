from pathlib import Path
import os
import numpy as np,json,trimesh
from embreex import rtcore_scene
from embreex.mesh_construction import TriangleMesh
r=Path(os.environ['COMPAIR_ROOT'])/'site/public/samples/gantry-review';s=json.loads((r/'scene.json').read_text());blob=(r/'geometry.bin').read_bytes()
for target,which in [('parts',[(i,o) for i,o in enumerate(s['head'])]),('plates',[(99,s['base'][11]),(9,s['head'][9])])]:
 parts=[]
 for i,o in which:
  m=s['meshes'][o['g']];v=np.frombuffer(blob,np.float32,m['v']*3,m['po']).reshape(-1,3);t=np.array(o['m']).reshape(3,4);v=v@t[:,:3].T+t[:,3];f=np.frombuffer(blob,np.uint16 if m['u16'] else np.uint32,m['i'],m['io']).reshape(-1,3)
  mesh=trimesh.Trimesh(v,f);mesh.update_faces(mesh.nondegenerate_faces());mesh=trimesh.graph.smooth_shade(mesh,angle=np.radians(40));parts.append((i,mesh))
 scene=rtcore_scene.EmbreeScene();geo=TriangleMesh(scene,np.concatenate([m.triangles for _,m in parts]).astype('f'))
 with open(target+'.bin','wb') as out:
  for i,m in parts:
   v=m.vertices;n=m.vertex_normals;oc=np.zeros(len(v));total=oc.copy()
   for j in range(64):
    z=(j+.5)/32-1;a=np.sqrt(1-z*z);d=np.array([a*np.sin(j*2.39996),a*np.cos(j*2.39996),z]);nd=(n@d).clip(0,1);hits=scene.run((v+n*.03).astype('f'),np.tile(d,(len(v),1)).astype('f'),dists=np.full(len(v),18,'f'));oc+=(hits<0)*nd;total+=nd
   pack=np.column_stack([v,n,np.clip(oc/total,.1,1)]);np.array([i,len(v),len(m.faces)],'i').tofile(out);pack.astype('f').tofile(out);m.faces.astype('i').tofile(out)
   if target=='plates': print(i,v.min(0),v.max(0))
