import type { MemoryTerrainLink } from "../../shared/project-memory/contracts.js";
import type { AtlasPoint } from "./memory-atlas-model.js";

type Camera = { x: number; y: number; scale: number };
type PositionedEdge = { from: AtlasPoint; to: AtlasPoint; kind: MemoryTerrainLink["kind"] };

function curve(edge: PositionedEdge) {
  const { from, to } = edge;
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const sign = from.x <= to.x ? 1 : -1;
  const arc = Math.min(distance * 0.25, 85);
  return {
    x: (from.x + to.x) / 2 + ((to.y - from.y) / Math.max(distance, 1)) * arc * sign,
    y: (from.y + to.y) / 2 - ((to.x - from.x) / Math.max(distance, 1)) * arc * sign,
  };
}

export function atlasPositionedEdges(points: readonly AtlasPoint[], links: readonly MemoryTerrainLink[]) {
  const index = new Map(points.map((point) => [point.entry.id, point]));
  return links.flatMap(({ from, to, kind }) => {
    const a = index.get(from),
      b = index.get(to);
    return a && b ? [{ from: a, to: b, kind }] : [];
  });
}

export function paintAtlas(
  canvas: HTMLCanvasElement,
  camera: Camera,
  width: number,
  height: number,
  edges: readonly PositionedEdge[],
  palette: string[],
  selected: string,
  pulse: number,
) {
  const ratio = Math.min(2, devicePixelRatio || 1);
  const pixelWidth = Math.max(1, Math.round(width * ratio));
  const pixelHeight = Math.max(1, Math.round(height * ratio));
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  const context = canvas.getContext("2d");
  if (!context) return;
  context.resetTransform();
  context.clearRect(0, 0, pixelWidth, pixelHeight);
  const { scale, x, y } = camera;
  context.setTransform(scale * ratio, 0, 0, scale * ratio, x * ratio, y * ratio);
  for (const edge of edges) {
    const { from, to, kind } = edge;
    const proof = kind === "sameSource" || kind === "sameTopic";
    const strong = !!selected && (from.entry.id === selected || to.entry.id === selected);
    const bend = curve(edge);
    context.globalAlpha = strong ? (proof ? 0.68 : 0.95) : selected ? (proof ? 0.075 : 0.22) : proof ? 0.25 : 0.58;
    context.strokeStyle = palette[proof ? 10 : from.color]!;
    context.lineWidth = (strong ? 1.9 : 1.1) / scale;
    context.setLineDash(proof ? [3 / scale, 4 / scale] : []);
    context.beginPath();
    context.moveTo(from.x, from.y);
    context.quadraticCurveTo(bend.x, bend.y, to.x, to.y);
    context.stroke();
    if (strong && !proof && pulse > 0 && pulse < 1) {
      const unit = 1 - pulse;
      const cx = unit * unit * from.x + 2 * unit * pulse * bend.x + pulse * pulse * to.x;
      const cy = unit * unit * from.y + 2 * unit * pulse * bend.y + pulse * pulse * to.y;
      context.fillStyle = palette[from.color]!;
      context.shadowColor = palette[from.color]!;
      context.shadowBlur = 13;
      context.beginPath();
      context.arc(cx, cy, 3.4 / scale, 0, Math.PI * 2);
      context.fill();
      context.shadowBlur = 0;
    }
  }
}
