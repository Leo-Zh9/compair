import { poses } from "../../../scripts/shared-cases.mjs";

const sdf = (parts) => `<sdf version="1.9"><model name="m">${parts.map(({ name, at, size }) => `<link name="${name}"><pose>${at.map((x) => x / 1000).join(" ")} 0 0 0</pose>`
  + `<visual name="look"><geometry><box><size>${size.map((x) => x / 1000).join(" ")}</size></box></geometry></visual></link>`).join("")}</model></sdf>`;

export const cases = {
  sdf: [sdf, poses, /SDF|robot description/],
};
