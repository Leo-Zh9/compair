export const docs = {
  guide: [
    "| STL, OBJ or PLY | Surface changes across two revisions or different formats | Check units and coordinate axes. Comparing an assembly to one STL or PLY combines the surfaces and drops the parts list. An ASCII STL is read with all its bodies, or refused when it is cut off or a facet cannot be read. Both can be in UTF-8, or in UTF-16 with its mark at the start. Loose lines, points and curves in an OBJ are not measured: the report counts them and says when they differ. Here and for other geometry that is not measured, places within 0.001 mm, or a little more far from the origin, count as equal. OBJ free-form surfaces are refused. A PLY needs faces: point clouds and triangle strips are refused, and colors are not compared. |",
  ],
  llms: ["STL"],
};
