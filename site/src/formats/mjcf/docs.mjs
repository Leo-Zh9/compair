export const docs = {
  guide: [
    "| MuJoCo MJCF (.xml) | Bodies, joints, limits, axes, mass, inertia, geoms, sites, and the paths and scales of meshes | Values from default classes are worked out first, so moving a value into a class is no change. The same pose as another kind of angle, as a quaternion or as two end points is no change, up to 0.000002. A geom that collides with nothing is listed as visual, a colliding one in a group from 3 as collision, and any other as geom. Without names, bodies and joints are paired by what they hold and by their order. Planes, meshes and height fields are compared, but not drawn. Actuators, sensors, tendons, contact, colors, cameras, lights, flexible, composite and replicated bodies, plugins and all settings are counted, and the report says when they differ. Expand includes first. A template, a DOCTYPE, global coordinates or a scaled frame is refused, and so is an XML file that is neither a MuJoCo model nor a URDF. Compare a MuJoCo model only with a MuJoCo model. |",
  ],
  llms: ["MuJoCo MJCF"],
  llmsPlace: 206,
};
