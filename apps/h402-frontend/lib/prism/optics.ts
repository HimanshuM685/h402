type Point = { x: number; y: number };
type Edge = { from: Point; to: Point; normal: Point };
type LightSegment = { from: Point; to: Point; energy: number; inside: boolean; hit?: Edge };
type RGB = readonly [number, number, number];
type Sample = { index: number; segment: LightSegment };
type LightFrame = { origin: Point; entry: Point; paths: Map<string, Sample[]>; far: number };

const add = (a: Point, b: Point) => ({ x: a.x + b.x, y: a.y + b.y });
const scale = (a: Point, k: number) => ({ x: a.x * k, y: a.y * k });
const sub = (a: Point, b: Point) => add(a, scale(b, -1));
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;
const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x;
const lerp = (a: Point, b: Point, t: number) => add(a, scale(sub(b, a), t));
const unit = (v: Point) => scale(v, 1 / Math.hypot(v.x, v.y));
const rotate = (v: Point, angle: number) => ({
  x: v.x * Math.cos(angle) - v.y * Math.sin(angle),
  y: v.x * Math.sin(angle) + v.y * Math.cos(angle),
});

export function triangleEdges(side: number): Edge[] {
  const radius = side / Math.sqrt(3);
  const corners = [{ x: 0, y: -radius }, { x: side / 2, y: radius / 2 }, { x: -side / 2, y: radius / 2 }];
  return corners.map((from, i) => {
    const to = corners[(i + 1) % 3];
    return { from, to, normal: unit({ x: to.y - from.y, y: from.x - to.x }) };
  });
}

function spectrum(nm: number): RGB {
  if (nm < 440) return [0.58 * (440 - nm) / 30, 0, 1];
  if (nm < 490) return [0, (nm - 440) / 50, 1];
  if (nm < 510) return [0, 1, (510 - nm) / 20];
  if (nm < 580) return [(nm - 510) / 70, 1, 0];
  if (nm < 645) return [1, (645 - nm) / 65, 0];
  return [1, 0, 0];
}

const wavelengths = Array.from({ length: 72 }, (_, index) => 410 + index * 285 / 71);
const colors = wavelengths.map(spectrum);
const channelTotals = [0, 1, 2].map(channel => colors.reduce((sum, color) => sum + color[channel], 0));
const balanced = colors.map(color => {
  const weight = Math.max(...color.map((component, channel) => component / channelTotals[channel]));
  const rgb = color.map((component, channel) => component / (channelTotals[channel] * weight)) as unknown as RGB;
  return { rgb, weight };
});

export function traceLight(side: number, width: number, height: number, aimX: number, aimY: number): LightFrame {
  const edges = triangleEdges(side);
  const right = edges[0];
  const entry = lerp(right.from, right.to, .08 + .84 * aimX);
  const angle = (aimY < .5 ? -35 + 190 * aimY : 60 + 30 * (aimY - .5)) * Math.PI / 180;
  const direction = rotate(scale(right.normal, -1), angle);
  const far = Math.hypot(width, height) * 1.5;
  const origin = sub(entry, scale(direction, far));
  const paths = new Map<string, Sample[]>();

  function append(key: string, index: number, segment: LightSegment) {
    const group = paths.get(key);
    if (group) group.push({ index, segment });
    else paths.set(key, [{ index, segment }]);
  }

  for (const [index, wave] of wavelengths.entries()) {
    const ior = 1.2 + .1 / (wave / 1000) ** 2;
    scatter(entry, direction, 0, false, 1, "", 0);

    function scatter(point: Point, incoming: Point, face: number, inside: boolean, energy: number, path: string, depth: number) {
      if (depth >= 7) return;
      const normal = scale(edges[face].normal, inside ? -1 : 1);
      const n1 = inside ? ior : 1;
      const n2 = inside ? 1 : ior;
      const incidence = Math.max(0, -dot(incoming, normal));
      const eta = n1 / n2;
      const k = 1 - eta * eta * (1 - incidence * incidence);
      let reflectance = 1;

      if (k >= 0) {
        const cosine = Math.sqrt(k);
        const rs = (n1 * incidence - n2 * cosine) / (n1 * incidence + n2 * cosine);
        const rp = (n2 * incidence - n1 * cosine) / (n2 * incidence + n1 * cosine);
        reflectance = (rs * rs + rp * rp) / 2;
        const transmitted = energy * (1 - reflectance);
        if (transmitted > .08) {
          const out = unit(add(scale(incoming, eta), scale(normal, eta * incidence - cosine)));
          segment(out, !inside, transmitted, `${path}T${face}`);
        }
      }

      const reflected = energy * reflectance;
      if (reflected > .12) {
        segment(add(incoming, scale(normal, 2 * incidence)), inside, reflected, `${path}R${face}`);
      }

      function segment(out: Point, inGlass: boolean, power: number, key: string) {
        if (!inGlass) {
          append(key, index, { from: point, to: add(point, scale(out, far)), energy: power, inside: false, hit: edges[face] });
          return;
        }
        let distance = Infinity;
        let hit = -1;
        for (const [edgeIndex, edge] of edges.entries()) {
          if (edgeIndex === face) continue;
          const extent = sub(edge.to, edge.from);
          const denominator = cross(out, extent);
          if (Math.abs(denominator) < .00001) continue;
          const relative = sub(edge.from, point);
          const t = cross(relative, extent) / denominator;
          const u = cross(relative, out) / denominator;
          if (t > .001 && t < distance && u >= 0 && u <= 1) {
            distance = t;
            hit = edgeIndex;
          }
        }
        if (hit < 0) return;
        const next = add(point, scale(out, distance));
        append(`${key}:${hit}`, index, { from: point, to: next, energy: power, inside: true, hit: edges[hit] });
        scatter(next, out, hit, true, power, key, depth + 1);
      }
    }
  }

  return { origin, entry, paths, far };
}

const shade = (color: RGB, alpha: number) =>
  `rgba(${color.map(channel => Math.round(channel * 255)).join(",")},${Math.min(1, alpha)})`;
const white: RGB = [1, 1, 1];

const motes = Array.from({ length: 70 }, (_, i) => {
  const seed = (n: number) => ((Math.sin(n * 12.9898) * 43758.5453) % 1 + 1) % 1;
  return { drift: seed(i + 1), spread: seed(i + 71) - .5, radius: .5 + seed(i + 141) * 1.1, phase: seed(i + 211) * 6.28 };
});

export function drawLight(
  ctx: CanvasRenderingContext2D,
  frame: LightFrame,
  project: (point: Point) => Point,
  side: number,
  time: number,
  mobile: boolean,
) {
  const start = project(frame.origin);
  const entry = project(frame.entry);
  const incoming = sub(start, entry);
  const tangent = unit({ x: -incoming.y, y: incoming.x });
  const beamScale = mobile ? .8 : 1;

  function line(from: Point, to: Point, width: number, style: string | CanvasGradient) {
    ctx.lineWidth = width;
    ctx.strokeStyle = style;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
  }
  function dotAt(point: Point, radius: number, color: string) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(point.x, point.y, radius, 0, 2 * Math.PI);
    ctx.fill();
  }
  function glint(point: Point, edge: Edge, alpha: number) {
    if (alpha <= .08) return;
    const gradient = ctx.createRadialGradient(point.x, point.y, 0, point.x, point.y, side * .2);
    gradient.addColorStop(0, shade(white, alpha));
    gradient.addColorStop(1, shade(white, 0));
    line(project(edge.from), project(edge.to), 2, gradient);
    dotAt(point, 2.6, shade(white, alpha * .8));
  }

  ctx.globalCompositeOperation = "lighter";
  ctx.lineCap = "round";
  line(start, entry, 12 * beamScale, shade(white, .3));
  line(start, entry, 4.5 * beamScale, shade(white, 1));
  for (const mote of motes) {
    const t = ((mote.drift + time * .000035) % 1) * .64;
    const spread = mote.spread * (5 + t * 94);
    const alpha = (.65 + Math.sin(time * .0018 + mote.phase) * .35) * .75;
    dotAt(add(lerp(entry, start, t), scale(tangent, spread)), mote.radius, shade(white, alpha));
  }

  for (const group of frame.paths.values()) {
    const projected = group.map(({ index, segment }) => ({
      index, segment, from: project(segment.from), to: project(segment.to),
    }));
    for (let i = 1; i < projected.length; i++) {
      const a = projected[i - 1];
      const b = projected[i];
      if (b.index !== a.index + 1) continue;
      const color = colors[a.index];
      const alpha = a.segment.energy * (a.segment.inside ? .5 : .78);
      ctx.fillStyle = shade(color, alpha);
      if (!a.segment.inside) {
        const gradient = ctx.createLinearGradient(a.from.x, a.from.y, a.to.x, a.to.y);
        for (const [offset, intensity] of [[0, 1], [.3, .75], [.7, .25], [1, 0]]) {
          gradient.addColorStop(offset, shade(color, alpha * intensity));
        }
        ctx.fillStyle = gradient;
      }
      ctx.beginPath();
      ctx.moveTo(a.from.x, a.from.y);
      ctx.lineTo(a.to.x, a.to.y);
      ctx.lineTo(b.to.x, b.to.y);
      ctx.lineTo(b.from.x, b.from.y);
      ctx.closePath();
      ctx.fill();
    }
    for (const ray of projected) {
      const { rgb, weight } = balanced[ray.index];
      const alpha = weight * ray.segment.energy * 2.2;
      const end = ray.segment.inside ? ray.to : lerp(ray.from, ray.to, .57);
      const ramp = ctx.createLinearGradient(ray.from.x, ray.from.y, end.x, end.y);
      ramp.addColorStop(0, shade(rgb, alpha));
      ramp.addColorStop(1, shade(rgb, ray.segment.inside ? alpha : 0));
      line(ray.from, end, ray.segment.inside ? 4 : 3.4, ramp);
    }
    const middle = projected[Math.floor(projected.length / 2)];
    if (middle?.segment.inside && middle.segment.hit) glint(middle.to, middle.segment.hit, middle.segment.energy * .42);
  }
  glint(entry, triangleEdges(side)[0], .7);
  ctx.globalCompositeOperation = "source-over";
}
