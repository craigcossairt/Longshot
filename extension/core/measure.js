// The adaptive tiler can stop before an extremely large page runs to its end.
// Iterating lazily avoids allocating all offsets on a sudden jump in height.
export function* tileOffsets(full, view, overlap = 0) {
  if (!Number.isFinite(full) || !Number.isFinite(view) || view <= 0 ||
      !Number.isFinite(overlap) || overlap < 0 || overlap >= view) throw new Error("Invalid capture dimensions");
  const last = Math.max(0, full - view);
  for (let v = 0; v < last; v += view - overlap) yield v;
  yield last;
}

export function positions(full, view) {
  return [...tileOffsets(full, view)];
}
