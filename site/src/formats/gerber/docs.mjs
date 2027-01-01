export const docs = {
  readme: [
    "| Gerber, Excellon drill | Pads, tracks, areas, holes and slots of one layer of a circuit board. The Action reviews them only when `paths` names them |",
  ],
  guide: [
    "| Gerber RS-274X, X2 and X3 | Place, shape and size of pads, tracks and areas in one layer of a circuit board | Apertures, macros, arcs, areas, step and repeat, block apertures and polarity are read. Names of nets and parts are not compared. |",
    "| Excellon DRL or XLN | Place and diameter of holes, and the ends and width of slots | The file has to say its unit, and where the decimal point is. Tool numbers, speeds and plating are not compared. |",
  ],
  llms: ["Gerber", "Excellon drill files"],
  llmsPlace: 265,
  action: { place: 266, named: true },
};
