export const docs = {
  readme: [
    "| URDF, expanded Xacro, Gazebo SDF, MuJoCo MJCF | Link and joint properties, not the meshes they refer to |",
  ],
  guide: [
    "| URDF or expanded Xacro | Changes to links, joints, limits, axes, mass, inertia, visual and collision declarations | External mesh paths and scales are compared. Use a separate mesh comparison for their contents. Default values and the order of visual and collision elements do not count as changes, and neither does rounding: lengths and angles that differ by up to 0.0000005 m or rad are equal, and other numbers, such as masses and mesh scales, by up to a billionth of their value. A joint with a new name between the same two links is listed as renamed. |",
  ],
  llms: ["URDF/Xacro"],
};
