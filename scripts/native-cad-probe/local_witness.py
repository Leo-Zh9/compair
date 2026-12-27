"""Research-only native point-to-trimmed-surface witness on known same-frame edits.

A measured candidate is numerical evidence, not a certified global minimum
distance. No candidate does not imply equivalent geometry. Never use this
diagnostic on unpaired bodies or uncertain alignment.
"""
import argparse
import json
import math
import sys
import time
from pathlib import Path
import numpy as np
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'workers/geometry'))
from datum_geom.equivalence import _Faces, _farthest, _closest, _nearest, Budget
from OCP.BRep import BRep_Tool
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.GeomAPI import GeomAPI_ProjectPointOnSurf
from OCP.IntTools import IntTools_FClass2d
from OCP.gp import gp_Pnt2d
from OCP.TopAbs import TopAbs_IN

import oracle

def bored_box(depth):
    # Keep outer dimensions unchanged; blind bore bottom moves by the prescribed delta.
    block=BRepPrimAPI_MakeBox(50,50,10).Shape()
    tool=BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(25,25,10.5),gp_Dir(0,0,-1)),5,depth+0.5).Shape()
    op=BRepAlgoAPI_Cut(block,tool)
    assert op.IsDone()
    return op.Shape()

def projected_face_centres(a,b,m,budget,tol):
    _,gap=_nearest(a,b,m)
    for i in np.argsort(-gap):
        if budget.spent(): return None
        f=a.faces[i]
        geom=BRep_Tool.Surface_s(f)
        center=gp_Pnt(*map(float,a.centres[i]))
        pr=GeomAPI_ProjectPointOnSurf(center,geom)
        if pr.NbPoints()==0: continue
        u,v=pr.LowerDistanceParameters()
        classify=IntTools_FClass2d(f,1e-6)
        if not math.isfinite(u) or not math.isfinite(v) or classify.Perform(gp_Pnt2d(u,v))!=TopAbs_IN: continue
        p=BRepAdaptor_Surface(f).Value(u,v)
        # Confirm the candidate is on its own trimmed face before measuring.
        check, own=_closest([p],f,budget=budget)
        if check is None or own>1e-6: continue
        pairs,off=_closest([p],b.skin,budget=budget)
        if pairs is None or budget.spent(): return None
        if off>tol:
            return {'distance': off, 'points': pairs[0], 'faceIndex': int(i)}
    return None

def analyze(a,b,tol=0.15):
    start=time.perf_counter()
    aa,bb=_Faces(a),_Faces(b)
    prepare_ms=(time.perf_counter()-start)*1000
    budget=Budget()
    budget.deadline=time.monotonic()+8
    budget.queries=4000
    m=np.eye(4)
    forward=_farthest(aa,bb,m,budget,tol=tol)
    reverse=None
    if not budget.spent() and (forward is None or forward<=tol):
        reverse=_farthest(bb,aa,m,budget,tol=tol)
    sample_ms=(time.perf_counter()-start)*1000
    sample_queries=4000-budget.queries
    sample_spent=budget.spent()
    budget=Budget()
    budget.deadline=time.monotonic()+8
    budget.queries=4000
    center_start=time.perf_counter()
    cf=projected_face_centres(aa,bb,m,budget,tol)
    cr=projected_face_centres(bb,aa,m,budget,tol) if cf is None else None
    if cf is not None: cf['direction'] = 'base-to-head'
    if cr is not None: cr['direction'] = 'head-to-base'
    return {'prepareMs':prepare_ms,'totalMs':sample_ms,
            'centerWitness':cf or cr,'centerMs':(time.perf_counter()-center_start)*1000,
            'centerQueriesUsed':4000-budget.queries,'centerBudgetSpent':budget.spent(),
            'forward':forward,'reverse':reverse,'queriesUsed':sample_queries,
            'witness':any(v is not None and v>tol for v in (forward,reverse)),
            'budgetSpent':sample_spent}

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    group=p.add_mutually_exclusive_group(required=True)
    group.add_argument('--bore',type=float)
    group.add_argument('--files',nargs=2,type=Path)
    a=p.parse_args()
    if a.bore is not None:
        base,head=bored_box(2),bored_box(2+a.bore)
        truth=[oracle.source_measure(s)['bounds'] for s in (base,head)]
        assert max(abs(x-y) for x,y in zip(*truth))<oracle.EPS
    else:
        base,head=(oracle.read(f) for f in a.files)
    print(json.dumps(analyze(base,head)),flush=True)
