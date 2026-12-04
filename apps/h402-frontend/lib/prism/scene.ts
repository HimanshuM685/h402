import {
  BackSide, BufferAttribute, BufferGeometry, CanvasTexture, CustomBlending, HalfFloatType,
  InterleavedBuffer, InterleavedBufferAttribute, LinearSRGBColorSpace, Matrix4, Mesh,
  NoToneMapping, OneFactor, OneMinusSrcAlphaFactor, OrthographicCamera, PerspectiveCamera,
  PlaneGeometry, Scene, ShaderMaterial, Vector3, Vector4, WebGLRenderer, WebGLRenderTarget,
} from "three";
import { prismMeshData, prismPlanes } from "./mesh";
import { backgroundFragment, backFragment, displayFragment, frontFragment, glassVertex, screenVertex } from "./glass";

export type PrismLayout = { width: number; height: number; cx: number; cy: number; side: number; ratio: number; mobile: boolean };
type Point = { x: number; y: number };

export function buildScene(canvas: HTMLCanvasElement, glow: HTMLCanvasElement) {
  const context = canvas.getContext("webgl2", { antialias: true, alpha: false });
  if (!context?.getExtension("EXT_color_buffer_float")) return null;

  const renderer = new WebGLRenderer({ canvas, context, antialias: true });
  renderer.autoClear = false;
  renderer.outputColorSpace = LinearSRGBColorSpace;
  renderer.toneMapping = NoToneMapping;
  const target = new WebGLRenderTarget(1, 1, { type: HalfFloatType, colorSpace: LinearSRGBColorSpace });
  const light = new CanvasTexture(glow);
  light.generateMipmaps = false;

  const viewProjection = new Matrix4();
  const camera = new PerspectiveCamera(48, 1, .1, 12000);
  const flatCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 2);
  const bounds = prismPlanes().map(plane => new Vector4(...plane));
  const uniforms = { uPlanes: { value: bounds }, uSide: { value: 1 } };
  const fullScreen = new PlaneGeometry(2, 2);
  const background = new ShaderMaterial({
    vertexShader: screenVertex, fragmentShader: backgroundFragment,
    uniforms: { uLight: { value: light } }, depthTest: false, depthWrite: false,
  });
  const presentation = new ShaderMaterial({
    vertexShader: screenVertex, fragmentShader: displayFragment,
    uniforms: { uTarget: { value: target.texture } }, depthTest: false, depthWrite: false,
  });
  const back = new ShaderMaterial({
    vertexShader: glassVertex, fragmentShader: backFragment, uniforms, side: BackSide,
    transparent: true, depthWrite: false, blending: CustomBlending,
    blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
  });
  const front = new ShaderMaterial({
    vertexShader: glassVertex, fragmentShader: frontFragment,
    uniforms: { ...uniforms, uViewProj: { value: viewProjection }, uTarget: { value: target.texture } },
  });
  const data = prismMeshData();
  const vertices = new InterleavedBuffer(data.vertices, 6);
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new InterleavedBufferAttribute(vertices, 3, 0));
  geometry.setAttribute("normal", new InterleavedBufferAttribute(vertices, 3, 3));
  geometry.setIndex(new BufferAttribute(data.indices, 1));
  const bgScene = new Scene().add(new Mesh(fullScreen, background));
  const displayScene = new Scene().add(new Mesh(fullScreen, presentation));
  const backMesh = new Mesh(geometry, back);
  const frontMesh = new Mesh(geometry, front);
  const backScene = new Scene().add(backMesh);
  const frontScene = new Scene().add(frontMesh);
  const point = new Vector3();
  let layout: PrismLayout;

  return {
    resize(size: PrismLayout) {
      layout = size;
      const { width, height, ratio, cx, cy, side } = size;
      renderer.setPixelRatio(ratio);
      renderer.setSize(width, height, false);
      target.setSize(Math.round(width * ratio), Math.round(height * ratio));
      camera.aspect = width / height;
      camera.setViewOffset(width, height, width / 2 - cx, height / 2 - cy, width, height);
      for (const mesh of [backMesh, frontMesh]) mesh.scale.setScalar(side);
      uniforms.uSide.value = side;
    },
    aim(x: number, y: number) {
      const distance = (layout.height / 2) / Math.tan(24 * Math.PI / 180);
      const yaw = x * Math.PI * 3.5 / 180;
      const pitch = y * Math.PI * 3.5 / 180;
      camera.position.set(distance * Math.sin(yaw) * Math.cos(pitch), distance * Math.sin(pitch), distance * Math.cos(yaw) * Math.cos(pitch));
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    },
    project({ x, y }: Point): Point {
      point.set(x, -y, 0).applyMatrix4(viewProjection);
      return { x: (point.x + 1) * layout.width / 2, y: (1 - point.y) * layout.height / 2 };
    },
    render() {
      light.needsUpdate = true;
      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(bgScene, flatCamera);
      renderer.render(backScene, camera);
      renderer.setRenderTarget(null);
      renderer.clear();
      renderer.render(displayScene, flatCamera);
      renderer.render(frontScene, camera);
    },
    dispose() {
      renderer.dispose();
      target.dispose();
      light.dispose();
      geometry.dispose();
      fullScreen.dispose();
      for (const material of [background, presentation, back, front]) material.dispose();
    },
  };
}
