export function calibrateKm(rawKm, anchors) {
  if (anchors.length < 2) throw new Error("calibrateKm needs at least two anchors");
  for (let i = 1; i < anchors.length; i++) {
    if (anchors[i].index < anchors[i - 1].index) {
      throw new Error(`calibrateKm: anchor ${i} index (${anchors[i].index}) precedes anchor ${i - 1} (${anchors[i - 1].index})`);
    }
    if (anchors[i].km < anchors[i - 1].km) {
      throw new Error(`calibrateKm: anchor ${i} km (${anchors[i].km}) precedes anchor ${i - 1} (${anchors[i - 1].km})`);
    }
  }

  const out = new Array(rawKm.length);
  const first = anchors[0];
  for (let v = 0; v < first.index; v++) {
    out[v] = Math.max(0, first.km - (rawKm[first.index] - rawKm[v]));
  }

  for (let i = 0; i < anchors.length - 1; i++) {
    const a = anchors[i];
    const b = anchors[i + 1];
    const rawSpan = rawKm[b.index] - rawKm[a.index];
    const targetSpan = b.km - a.km;
    for (let v = a.index; v < b.index; v++) {
      const t = rawSpan > 0 ? (rawKm[v] - rawKm[a.index]) / rawSpan : 0;
      out[v] = a.km + t * targetSpan;
    }
    out[b.index] = b.km;
  }

  const last = anchors[anchors.length - 1];
  for (let v = last.index + 1; v < rawKm.length; v++) {
    out[v] = last.km + (rawKm[v] - rawKm[last.index]);
  }
  return out;
}
