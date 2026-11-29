import type { AtlasLayout, AtlasPoint } from "./memory-atlas-model.js";

type Point = { x: number; y: number };
type Camera = Point & { scale: number };
type Bounds = Pick<AtlasLayout, "width" | "height">;
const limit = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const duration = 420;

/** Keeps graph coordinates independent of input, display resolution and responsive layout. */
export function mountAtlasCamera(
  scene: HTMLElement,
  motion: MediaQueryList,
  update: (camera: Camera, width: number, height: number) => void,
) {
  let camera: Camera = { x: 0, y: 0, scale: 1 };
  let bounds: Bounds = { width: 1, height: 1 };
  let width = 1,
    height = 1,
    home = 1,
    frame = 0;
  let moved = false;
  let origin: Point | undefined;
  const pointers = new Map<number, Point>();
  const events = new AbortController();
  const { signal } = events;
  const paint = () => update(camera, width, height);
  const local = ({ clientX, clientY }: PointerEvent | WheelEvent) => {
    const { left, top } = scene.getBoundingClientRect();
    return { x: clientX - left, y: clientY - top };
  };
  const middle = () => ({ x: width / 2, y: height / 2 });
  const zoomAround = (factor: number, point: Point) => {
    const scale = limit(camera.scale * factor, Math.max(0.015, home * 0.65), Math.max(2.6, home * 1.5));
    const ratio = scale / camera.scale;
    return { scale, x: point.x - (point.x - camera.x) * ratio, y: point.y - (point.y - camera.y) * ratio };
  };
  function to(target: Camera, animate = true) {
    cancelAnimationFrame(frame);
    if (!animate || motion.matches) {
      camera = target;
      paint();
      return;
    }
    const initial = camera;
    const started = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - started) / duration);
      const ratio = 1 - (1 - progress) ** 3;
      camera = {
        x: initial.x + (target.x - initial.x) * ratio,
        y: initial.y + (target.y - initial.y) * ratio,
        scale: initial.scale + (target.scale - initial.scale) * ratio,
      };
      paint();
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }
  function fit(animate = true) {
    const padding = width < 500 ? 12 : 36;
    home = limit(Math.min((width - padding * 2) / bounds.width, (height - padding * 2) / bounds.height), 0.015, 1.24);
    to({ x: (width - bounds.width * home) / 2, y: (height - bounds.height * home) / 2, scale: home }, animate);
  }
  function resize() {
    const rectangle = scene.getBoundingClientRect();
    const nextWidth = Math.max(1, rectangle.width);
    const nextHeight = Math.max(1, rectangle.height);
    if (nextWidth === width && nextHeight === height) return;
    width = nextWidth;
    height = nextHeight;
    fit(false);
  }
  const observer = new ResizeObserver(resize);
  observer.observe(scene);
  resize();

  scene.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      to(zoomAround(Math.exp(-event.deltaY * 0.008), local(event)), false);
    },
    { passive: false, signal },
  );
  scene.addEventListener(
    "pointerdown",
    (event) => {
      if (event.button !== 0) return;
      if (!pointers.size) moved = false;
      if ((event.target as Element).closest("button:not([data-atlas-node])")) return;
      pointers.set(event.pointerId, local(event));
      if (pointers.size === 1) {
        moved = false;
        origin = local(event);
      }
    },
    { signal },
  );
  function pair() {
    const [a, b] = pointers.values();
    return a && b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) } : undefined;
  }
  scene.addEventListener(
    "pointermove",
    (event) => {
      const previous = pointers.get(event.pointerId);
      if (!previous) return;
      const position = local(event);
      const before = pair();
      pointers.set(event.pointerId, position);
      const after = pair();
      if (!moved && !after && origin && Math.hypot(position.x - origin.x, position.y - origin.y) < 7) return;
      moved = true;
      scene.dataset.dragging = "true";
      scene.setPointerCapture(event.pointerId);
      if (before && after) {
        const zoomed = zoomAround(after.distance / Math.max(1, before.distance), before);
        to({ ...zoomed, x: zoomed.x + after.x - before.x, y: zoomed.y + after.y - before.y }, false);
      } else {
        to({ ...camera, x: camera.x + position.x - previous.x, y: camera.y + position.y - previous.y }, false);
      }
    },
    { signal },
  );
  const release = (event: PointerEvent) => {
    pointers.delete(event.pointerId);
    if (!pointers.size) delete scene.dataset.dragging;
  };
  scene.addEventListener("pointerup", release, { signal });
  scene.addEventListener("pointercancel", release, { signal });
  scene.addEventListener("lostpointercapture", release, { signal });
  scene.addEventListener(
    "pointerleave",
    (event) => {
      if (!scene.hasPointerCapture(event.pointerId)) release(event);
    },
    { signal },
  );
  scene.addEventListener(
    "click",
    (event) => {
      if (!moved || event.detail === 0) return;
      moved = false;
      event.stopImmediatePropagation();
      event.preventDefault();
    },
    { capture: true, signal },
  );

  return {
    layout(size: Bounds, animate = true) {
      bounds = size;
      fit(animate);
    },
    fit,
    zoom(factor: number) {
      to(zoomAround(factor, middle()));
    },
    center(node: AtlasPoint, magnify: boolean) {
      resize();
      const scale = magnify ? Math.max(camera.scale, width < 500 ? 1.03 : 1.13) : camera.scale;
      to({ scale, x: width / 2 - node.x * scale, y: height / 2 - node.y * scale });
    },
    reveal(node: AtlasPoint) {
      const x = node.x * camera.scale + camera.x,
        y = node.y * camera.scale + camera.y;
      if (x < 30 || x > width - 30 || y < 30 || y > height - 30) this.center(node, false);
    },
    close() {
      events.abort();
      observer.disconnect();
      cancelAnimationFrame(frame);
    },
  };
}
