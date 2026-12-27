"""Assess candidate false positives on controlled unchanged geometry exports."""
from pathlib import Path
import sys,json,time,numpy as np
root=Path(__file__).resolve().parents[2]
from local_witness import oracle, _Faces, Budget, projected_face_centres
case=sys.argv[1]
out=Path(sys.argv[2])
base,head=(list(oracle.solids(oracle.read(root/'fixtures/controlled'/case/f'{s}.step'))) for s in ('base','head'))
a,b=([oracle.source_measure(x) for x in arr] for arr in (base,head))
rows=[]
used=set()
for i,m in enumerate(a):
    candidates=[j for j,n in enumerate(b) if max(abs(x-y) for x,y in zip(m['bounds'],n['bounds']))<1e-5]
    row={'base':i,'candidates':candidates}
    if len(candidates)==1 and candidates[0] not in used and m['valid'] and b[candidates[0]]['valid']:
        j=candidates[0]; used.add(j)
        start=time.perf_counter()
        try:
            aa,bb=_Faces(base[i]),_Faces(head[j])
            budget=Budget()
            budget.deadline=time.monotonic()+2
            budget.queries=4000
            w=projected_face_centres(aa,bb,np.eye(4),budget,.15)
            direction='base-to-head'
            if w is None and not budget.spent():
                w=projected_face_centres(bb,aa,np.eye(4),budget,.15)
                direction='head-to-base'
            row.update(witness=w,direction=direction,budgetSpent=budget.spent(),ms=(time.perf_counter()-start)*1000)
        except Exception as e:
            row['error']=str(e)
    else:
        row['error']='not independently uniquely paired valid solid'
    rows.append(row)
    out.write_text(json.dumps(rows,indent=2)+'\n')
    if row.get('witness') or row.get('error') or row.get('budgetSpent'): print(row,flush=True)
print(case,'pairs',len(rows),'positive candidates',sum(bool(r.get('witness')) for r in rows),'errors',sum('error' in r for r in rows),'budgets',sum(bool(r.get('budgetSpent')) for r in rows),flush=True)

assert len(used) == len(base) == len(head), 'incomplete independent pairing'
assert not any(r.get('witness') or r.get('error') or r.get('budgetSpent') for r in rows), 'control failed'
