export interface ChartPoint {
  x: number;
  y: number;
  value: number;
}

/** Keep missing sensor samples as gaps instead of joining values across them. */
export function buildChartSegments(
  values: Array<number | null>,
  width: number,
  height: number,
  pad: number,
): ChartPoint[][] {
  const finite = values.filter((value): value is number => value !== null && Number.isFinite(value));
  if (finite.length < 2) return [];

  const min = Math.min(...finite);
  const max = Math.max(...finite);
  const spread = Math.max(max - min, 8);
  const low = min - spread * 0.15;
  const high = max + spread * 0.15;
  const segments: ChartPoint[][] = [];
  let segment: ChartPoint[] = [];

  values.forEach((value, index) => {
    if (value === null || !Number.isFinite(value)) {
      if (segment.length) segments.push(segment);
      segment = [];
      return;
    }
    const x = values.length < 2 ? width / 2 : pad + index * (width - pad * 2) / (values.length - 1);
    const y = height - pad - (value - low) * (height - pad * 2) / (high - low);
    segment.push({ x, y, value });
  });
  if (segment.length) segments.push(segment);
  return segments;
}
