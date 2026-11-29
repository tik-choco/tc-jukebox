// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createVisualizerRenderer } from "../src/dashboard/visualizer/renderer";
import { webglScene } from "../src/dashboard/visualizer/webgl";
import { drawSpectrum } from "../src/dashboard/visualizer/canvas";
import { readVisualizerPalette } from "../src/dashboard/visualizer/palette";

vi.mock("../src/dashboard/visualizer/webgl", () => ({ webglScene: vi.fn() }));
vi.mock("../src/dashboard/visualizer/canvas", () => ({ drawSpectrum: vi.fn() }));
const options = { mode: "ball" as const, time: 1, intensity: 1, glitch: 0, glitchSeed: 0, particleBurst: 0,
  light: { exposure: 0.94, rim: 0.75, particleBrightness: 0.23, particleFraction: 0.55, bloom: 0.41 },
  scanlines: false, reducedMotion: false };
const frame = Array.from({ length: 164 }, (_, i) => i < 36 ? 100 : 128);
const scene = () => ({ render: vi.fn(), dispose: vi.fn() });
let canvas: HTMLCanvasElement;
beforeEach(() => {
  vi.clearAllMocks();
  canvas = document.createElement("canvas"); document.body.append(canvas);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

it("uses Canvas 2D spectrum when WebGL2 is unavailable and caps device pixel ratio", () => {
  const context = {} as CanvasRenderingContext2D;
  vi.spyOn(canvas, "getContext").mockImplementation((kind: string) => kind === "2d" ? context : null);
  vi.stubGlobal("devicePixelRatio", 4);
  const renderer = createVisualizerRenderer(canvas);
  renderer.render(frame, options);
  expect(renderer.kind).toBe("canvas2d"); expect(canvas.width).toBe(1280);
  expect(drawSpectrum).toHaveBeenCalledWith(context, frame, expect.objectContaining(options));
  renderer.dispose(); renderer.render(frame, options);
  expect(drawSpectrum).toHaveBeenCalledTimes(1);
});

it("recreates GPU resources after context restoration and removes listeners on disposal", () => {
  const first = scene(), restored = scene();
  vi.mocked(webglScene).mockReturnValueOnce(first).mockReturnValueOnce(restored);
  vi.spyOn(canvas, "getContext").mockReturnValue({} as WebGL2RenderingContext);
  const renderer = createVisualizerRenderer(canvas);
  renderer.render(frame, options);
  const lost = new Event("webglcontextlost", { cancelable: true });
  canvas.dispatchEvent(lost); renderer.render(frame, options);
  expect(lost.defaultPrevented).toBe(true); expect(first.render).toHaveBeenCalledTimes(1);
  canvas.dispatchEvent(new Event("webglcontextrestored")); renderer.render(frame, options);
  expect(restored.render).toHaveBeenCalledTimes(1);
  renderer.dispose(); renderer.dispose(); canvas.dispatchEvent(new Event("webglcontextrestored"));
  expect(restored.dispose).toHaveBeenCalledTimes(1); expect(webglScene).toHaveBeenCalledTimes(2);
});

it("releases live resources and switches to spectrum when drawing fails", () => {
  const failed = scene(); failed.render.mockImplementation(() => { throw new Error("driver failed"); });
  vi.mocked(webglScene).mockReturnValue(failed);
  const context = {} as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((kind: string) => kind === "2d" ? context : {} as WebGL2RenderingContext);
  const renderer = createVisualizerRenderer(canvas);
  renderer.render(frame, options);
  expect(failed.dispose).toHaveBeenCalledTimes(1); expect(renderer.kind).toBe("canvas2d");
  expect(document.querySelectorAll("canvas")).toHaveLength(2);
  expect(document.querySelector<HTMLCanvasElement>('canvas[data-renderer="canvas2d"]')).not.toBeNull();
  renderer.dispose(); expect(document.querySelectorAll("canvas")).toHaveLength(1);
  expect(canvas.style.display).toBe("");
});

it("restores the original surface after a failed initialization and subsequent context recovery", () => {
  vi.mocked(webglScene).mockImplementationOnce(() => { throw new Error("initial GPU failure"); }).mockReturnValueOnce(scene());
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((kind: string) => kind === "2d" ? {} as CanvasRenderingContext2D : {} as WebGL2RenderingContext);
  canvas.style.display = "block";
  const renderer = createVisualizerRenderer(canvas);
  expect(canvas.style.display).toBe("none");
  canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
  canvas.dispatchEvent(new Event("webglcontextrestored"));
  expect(renderer.kind).toBe("webgl2"); expect(canvas.style.display).toBe("block");
  expect(document.querySelectorAll("canvas")).toHaveLength(1);
  renderer.dispose();
});

it("draws every GPU mode and frees all programs, shaders, buffers, arrays, targets and feedback", async () => {
  const actual = await vi.importActual<typeof import("../src/dashboard/visualizer/webgl")>("../src/dashboard/visualizer/webgl");
  const methods = new Map<string, ReturnType<typeof vi.fn>>();
  const constants = new Map<string, number>();
  const gl = new Proxy({ canvas: { width: 640, height: 360 } }, {
    get(object, key) {
      if (key === "canvas") return object.canvas;
      const name = String(key);
      if (name === name.toUpperCase()) {
        if (!constants.has(name)) constants.set(name, constants.size + 1);
        return constants.get(name);
      }
      if (!methods.has(name)) methods.set(name, vi.fn((...args: unknown[]) => {
        if (name.startsWith("create")) return {};
        if (name === "getShaderParameter" || name === "getProgramParameter") return true;
        if (name === "getUniformLocation") return args[1];
        if (name === "getAttribLocation") return 0;
        if (name === "checkFramebufferStatus") {
          if (!constants.has("FRAMEBUFFER_COMPLETE")) constants.set("FRAMEBUFFER_COMPLETE", constants.size + 1);
          return constants.get("FRAMEBUFFER_COMPLETE");
        }
        return undefined;
      }));
      return methods.get(name);
    },
  }) as unknown as WebGL2RenderingContext;
  const resources = actual.webglScene(gl);
  const palette = readVisualizerPalette(canvas);
  for (const mode of ["ball", "spray", "spectrum"] as const) resources.render(frame, { ...options, mode, palette });
  resources.dispose();
  for (const name of ["Program", "Shader", "Buffer", "VertexArray", "Texture", "Framebuffer", "TransformFeedback"]) {
    const created = methods.get(`create${name}`)?.mock.calls.length;
    const deleted = methods.get(`delete${name}`)?.mock.calls.filter(([resource]) => resource !== null).length;
    expect(created, name).toBeGreaterThan(0); expect(deleted, name).toBe(created);
  }
  expect(methods.get("beginTransformFeedback")).toHaveBeenCalledTimes(1);
  expect(methods.get("drawArrays")!.mock.calls.length).toBeGreaterThan(9);
  const uniform = methods.get("uniform1f");
  expect(uniform).toHaveBeenCalledWith("rim", options.light.rim);
  expect(uniform).toHaveBeenCalledWith("particleBrightness", options.light.particleBrightness);
  expect(uniform).toHaveBeenCalledWith("visibleCount", 8192 * options.light.particleFraction);
  expect(uniform).toHaveBeenCalledWith("exposure", options.light.exposure);
  expect(uniform).toHaveBeenCalledWith("bloomStrength", options.light.bloom);
  expect(uniform).toHaveBeenCalledWith("glitchSeed", options.glitchSeed);
  expect(methods.get("uniform3f")).toHaveBeenCalledWith("colorA", ...palette.ball[0]);
  expect(methods.get("uniform3f")).toHaveBeenCalledWith("backgroundColor", ...palette.background);
});

it("reads live theme tokens for Canvas and GPU colors and retains exact Neon shader channels", () => {
  canvas.style.setProperty("--visualizer-primary", "#52687c");
  canvas.style.setProperty("--visualizer-spectrum-a", "#52687c");
  canvas.style.setProperty("--visualizer-canvas", "#f7f8f9");
  canvas.style.setProperty("--visualizer-ball-a", ".88 .08 .43");
  let palette = readVisualizerPalette(canvas);
  expect(palette.ball[0]).toEqual([.88, .08, .43]);
  expect(palette.ball[1]).toEqual([82 / 255, 104 / 255, 124 / 255]);
  expect(palette.canvas).toBe("#f7f8f9");
  canvas.style.setProperty("--visualizer-spectrum-a", "#c4d8eb");
  palette = readVisualizerPalette(canvas);
  expect(palette.spectrum[0]).toBe("#c4d8eb");
});

it("lowers internal resolution when rendering exceeds the frame budget", () => {
  vi.mocked(webglScene).mockReturnValue(scene());
  vi.spyOn(canvas, "getContext").mockReturnValue({} as WebGL2RenderingContext);
  let clock = 1;
  vi.spyOn(performance, "now").mockImplementation(() => { clock += 30; return clock; });
  vi.stubGlobal("devicePixelRatio", 1);
  const renderer = createVisualizerRenderer(canvas);
  for (let i = 0; i < 61; i++) renderer.render(frame, options);
  expect(canvas.width).toBe(512);
  renderer.dispose();
});
