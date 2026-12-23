"""Say what is in an added file, from the numbers that `datum describe` and `review.mjs --describe` write."""

UNITS = {1: "mm", 10: "cm", 25.4: "in", 1000: "m"}


def rounded(value):
    """Three digits, or one decimal from 100 on."""
    text = f"{value:.1f}" if value >= 100 else f"{float(f'{value:.3g}'):.9f}"
    return text.rstrip("0").rstrip(".")


def count(n, one, many=None):
    return f"{n} {one if n == 1 else many or one + 's'}"


def words(added):
    """For example "120 × 80 × 40 mm · 12 parts". Empty when nothing is known."""
    said = []
    if "size_mm" in added:
        unit = UNITS.get(added.get("mm_per_unit"))
        said.append(" × ".join(map(rounded, added["size_mm"])) + " mm" + (f", read as {unit}" if unit else ""))
    for key, *names in (("parts", "part"), ("entities", "entity", "entities"), ("links", "link"), ("joints", "joint")):
        if key in added:
            said.append(count(added[key], *names))
    moving, joints = added.get("moving_joints"), added.get("joints", 0)
    if moving is not None and moving < joints:
        said[-1] += f", {moving or 'none'} moving"
    return " · ".join(said)
