"""Run with freecadcmd from the repository root to rebuild the designed demo."""
import copy,json,sys
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'fixtures/generator'))
import model as M
from freecad_build import export
from stamp import pin_timestamp
base=M.gantry();head=copy.deepcopy(base)
expected=M.op_add_hole(head,'carriage_plate',(65,35,13))
expected+=M.op_move(head,'f.car_1',(-70,0,0))
expected+=M.op_remove(head,'f.leg_3')
expected+=M.op_add_part(head,'chain',M.part('cable_guide',M.bracket_l(180,24,5,holes=[(30,12,5),(150,12,5)])))
expected+=M.op_add(head,'frame',M.inst('f.chain','cable_guide','chain',(100,136,136)))
for name,spec in [('base',base),('head',head)]:
 M.finalize(spec);path=ROOT/'examples/gantry-review'/f'{name}.step';export(spec,str(path));pin_timestamp(str(path))
(ROOT/'examples/gantry-review/changes.json').write_text(json.dumps({'description':'Designed demonstration assembly. Added a 26 mm opening to both carriage plates, moved the rear carriage 70 mm, removed a support and added a cable guide.','expected':expected},indent=2)+'\n')
