export const docs = {
  guide: [
    "| Gazebo SDF | The same as for URDF, and poses, frames, nested models and the second axis of a joint | SDFormat 1.3 to 1.12, with one model or one world. A pose is compared in the frame that it is written in, so only the element that was edited is listed. The same pose in another frame, in degrees or as a quaternion is no change, up to 0.000001. Expand includes first, for example with `gz sdf -p`. A template, a DOCTYPE or a pose that cannot be worked out is refused. Materials, sensors, plugins, lights, contact, physics and world settings are counted, and the report says when they differ. Compare an SDF only with an SDF. |",
  ],
  llms: ["Gazebo SDF"],
};
