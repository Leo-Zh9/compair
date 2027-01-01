import { Matrix4, Quaternion, Vector3 } from "three";

/** The directions of a model that point up and to the right of the stage, a capital for the negative one: "zx" is as in its file. */
export type Orientation = string;
export const UPRIGHT: Orientation = "zx";

export const isOrientation = (value: unknown): value is Orientation =>
  typeof value === "string" && /^[xyz]{2}$/i.test(value) && value[0].toLowerCase() !== value[1].toLowerCase();

const letters = "xyz";
const directionOf = (letter: string) =>
  new Vector3().setComponent(letters.indexOf(letter.toLowerCase()), letter > "Z" ? 1 : -1);
const letterOf = (direction: Vector3) => {
  const parts = direction.toArray(), k = parts.reduce((most, part, i) => (Math.abs(part) > Math.abs(parts[most]) ? i : most), 0);
  return parts[k] > 0 ? letters[k] : letters[k].toUpperCase();
};

/** Takes a direction of the stage to the same one of the model. */
export function toModel(orientation: Orientation) {
  const up = directionOf(orientation[0]), right = directionOf(orientation[1]);
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(right, up.clone().cross(right), up));
}

/** After a quarter turn toward the viewer or to the right. `right` is that of the screen, as a direction of the model. */
export function quarterTurn(orientation: Orientation, way: "toward" | "right", right: Vector3): Orientation {
  const now = toModel(orientation), { x, y } = right.clone().applyQuaternion(now.clone().invert());
  const across = Math.abs(x) >= Math.abs(y) ? new Vector3(Math.sign(x) || 1, 0, 0) : new Vector3(0, Math.sign(y), 0);
  const axis = way === "toward" ? across : new Vector3(0, 0, 1).cross(across);
  const next = now.multiply(new Quaternion().setFromAxisAngle(axis, -Math.PI / 2));
  return letterOf(new Vector3(0, 0, 1).applyQuaternion(next)) + letterOf(new Vector3(1, 0, 0).applyQuaternion(next));
}
