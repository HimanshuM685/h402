"use client";

import { useEffect, useRef } from "react";
import type { PrismLayout } from "../lib/prism/scene";

export function Prism() {
  const stageRef = useRef<HTMLDivElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const lightRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const stage = stageRef.current;
    const canvas = glRef.current;
    const light = lightRef.current;
    if (!stage || !canvas || !light) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const scratch = document.createElement("canvas");
    const small = document.createElement("canvas");
    const ink = scratch.getContext("2d");
    const bloom = light.getContext("2d");
    const smallContext = small.getContext("2d");
    if (!ink || !bloom || !smallContext) return;

    let stopped = false;
    let stop = () => {};
    void Promise.all([import("../lib/prism/scene"), import("../lib/prism/optics")]).then(([{ buildScene }, { traceLight, drawLight, triangleEdges }]) => {
      if (stopped) return;
      let scene: ReturnType<typeof buildScene>;
      try { scene = buildScene(canvas, light); } catch { scene = null; }
      canvas.hidden = !scene;
      // The glass shader composites the same glow canvas as the 2D fallback.
      light.style.visibility = scene ? "hidden" : "visible";
      let frame = 0;
      let size: PrismLayout;
      let resizeTimer: ReturnType<typeof setTimeout>;
      let lastPaint = 0;
      let lastMove = performance.now();
      let targetX = .83, targetY = .42, x = targetX, y = targetY;
      let targetYaw = 0, targetPitch = 0, yaw = 0, pitch = 0;

      const draw = (now: number) => {
        frame = 0;
        if (!size || stopped) return;
        const still = reducedMotion.matches;
        const elapsed = Math.min(100, now - lastPaint);
        if (!still && elapsed < (size.mobile ? 31 : 24)) {
          frame = requestAnimationFrame(draw);
          return;
        }
        lastPaint = now;
        const { width, height, cx, cy, side, ratio, mobile } = size;
        if (!still && now - lastMove > 6000) {
          const phase = (now - lastMove - 6000) / 18000 * Math.PI * 2;
          targetX = .45 + .34 * Math.sin(phase);
          targetY = .37 + .34 * Math.sin(phase + Math.PI / 2);
        }
        const lampEase = still ? 1 : 1 - (1 - .12) ** (elapsed / 16.67);
        const cameraEase = still ? 1 : 1 - (1 - .08) ** (elapsed / 16.67);
        x += (targetX - x) * lampEase;
        y += (targetY - y) * lampEase;
        yaw += (targetYaw - yaw) * cameraEase;
        pitch += (targetPitch - pitch) * cameraEase;
        scene?.aim(mobile ? 0 : yaw, mobile ? -.13 : pitch);
        const project = scene ? scene.project : (point: { x: number; y: number }) => ({ x: cx + point.x, y: cy + point.y });
        const rays = traceLight(side, width, height, x, y);
        ink.setTransform(ratio, 0, 0, ratio, 0, 0);
        ink.clearRect(0, 0, width, height);
        drawLight(ink, rays, project, side, still ? 0 : now, mobile);

        bloom.clearRect(0, 0, light.width, light.height);
        const canBlur = typeof bloom.filter === "string";
        for (const [blur, intensity, downsample] of [[34, .6, 16], [12, .9, 6], [3.2, 1, 2]]) {
          bloom.globalAlpha = intensity;
          if (canBlur) {
            bloom.filter = `blur(${blur * ratio}px)`;
            bloom.drawImage(scratch, 0, 0);
          } else {
            small.width = Math.max(1, Math.round(light.width / downsample));
            small.height = Math.max(1, Math.round(light.height / downsample));
            smallContext.drawImage(scratch, 0, 0, small.width, small.height);
            bloom.drawImage(small, 0, 0, light.width, light.height);
          }
        }
        bloom.globalAlpha = 1;
        if (canBlur) bloom.filter = "none";
        if (scene) {
          scene.render();
        } else {
          bloom.save();
          bloom.scale(ratio, ratio);
          bloom.strokeStyle = "rgba(227,231,249,.28)";
          bloom.lineWidth = 1.25;
          bloom.beginPath();
          for (const [index, edge] of triangleEdges(side).entries()) {
            const point = project(edge.from);
            if (index === 0) bloom.moveTo(point.x, point.y);
            else bloom.lineTo(point.x, point.y);
          }
          bloom.closePath();
          bloom.stroke();
          bloom.restore();
        }
        if (!still) frame = requestAnimationFrame(draw);
      };

      function schedule() {
        if (!frame) frame = requestAnimationFrame(draw);
      }
      function resize() {
        const bounds = stage!.getBoundingClientRect();
        const width = Math.round(bounds.width);
        const height = Math.round(bounds.height);
        if (width < 1 || height < 1) return;
        const mobile = width < 820;
        const side = mobile ? Math.min(width * .72, height * .4, 400) : Math.min(width * .36, height * .62);
        const copyBottom = (stage!.parentElement?.querySelector(".hero-copy")?.getBoundingClientRect().bottom ?? 0) - bounds.top;
        const cx = width * (mobile ? .5 : .665);
        const cy = mobile ? Math.max(copyBottom + 24 + side * .62, (copyBottom + 24 + height) / 2) : height * .53;
        const ratio = Math.min(window.devicePixelRatio || 1, mobile ? 1.5 : 2);
        size = { width, height, cx, cy, side, ratio, mobile };
        light!.width = scratch.width = Math.round(width * ratio);
        light!.height = scratch.height = Math.round(height * ratio);
        scene?.resize(size);
        schedule();
      }
      const observer = new ResizeObserver(() => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(resize, 60);
      });
      observer.observe(stage);
      const copy = stage.parentElement?.querySelector(".hero-copy");
      if (copy) observer.observe(copy);
      void document.fonts.ready.then(() => { if (!stopped) resize(); });
      resize();

      function pointer(clientX: number, clientY: number) {
        const rect = stage!.getBoundingClientRect();
        const clamp = (value: number) => Math.min(1, Math.max(0, value));
        targetX = clamp((clientX - rect.left) / rect.width);
        targetY = clamp((clientY - rect.top) / rect.height);
        targetYaw = targetX * 2 - 1;
        targetPitch = 1 - targetY * 2;
        lastMove = performance.now();
        schedule();
      }
      function onPointer(event: PointerEvent) {
        if (event.isPrimary) pointer(event.clientX, event.clientY);
      }
      function onTouch(event: TouchEvent) {
        if (event.touches.length === 1) pointer(event.touches[0].clientX, event.touches[0].clientY);
      }
      function centerOrbit() {
        targetYaw = 0;
        targetPitch = 0;
      }
      function contextLost(event: Event) {
        event.preventDefault();
        scene?.dispose();
        scene = null;
        canvas!.hidden = true;
        light!.style.visibility = "visible";
        schedule();
      }

      window.addEventListener("pointermove", onPointer, { passive: true });
      window.addEventListener("pointerdown", onPointer, { passive: true });
      window.addEventListener("touchmove", onTouch, { passive: true });
      document.documentElement.addEventListener("pointerleave", centerOrbit);
      reducedMotion.addEventListener("change", schedule);
      canvas.addEventListener("webglcontextlost", contextLost);
      stop = () => {
        window.removeEventListener("pointermove", onPointer);
        window.removeEventListener("pointerdown", onPointer);
        window.removeEventListener("touchmove", onTouch);
        document.documentElement.removeEventListener("pointerleave", centerOrbit);
        reducedMotion.removeEventListener("change", schedule);
        canvas.removeEventListener("webglcontextlost", contextLost);
        observer.disconnect();
        clearTimeout(resizeTimer);
        cancelAnimationFrame(frame);
        scene?.dispose();
      };
    });
    return () => { stopped = true; stop(); };
  }, []);

  return (
    <div ref={stageRef} className="prism-stage" aria-hidden="true">
      <canvas ref={glRef} className="prism-gl" />
      <canvas ref={lightRef} className="prism-light" />
    </div>
  );
}
