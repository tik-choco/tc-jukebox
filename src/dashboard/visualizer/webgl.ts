import { fullscreenVertex, program, target } from "./gl";
import { particles } from "./particles";
import { ballVertex, ballFragment, spectrumFragment, blurFragment, compositeFragment } from "./shaders";
import type { RenderOptions } from "./types";
import { readVisualizerPalette, type RGB } from "./palette";

function sphere() {
  const vertices: number[] = [];
  const point = (latitude: number, longitude: number) => {
    const a = latitude / 48 * Math.PI, b = longitude / 80 * Math.PI * 2;
    return [Math.sin(a) * Math.cos(b), Math.cos(a), Math.sin(a) * Math.sin(b)];
  };
  for (let row = 0; row < 48; row++) for (let column = 0; column < 80; column++) {
    const a = point(row, column), b = point(row + 1, column), c = point(row, column + 1), d = point(row + 1, column + 1);
    vertices.push(...a, ...c, ...b, ...c, ...d, ...b);
  }
  return new Float32Array(vertices);
}

export function webglScene(gl: WebGL2RenderingContext) {
  const programs: WebGLProgram[] = [];
  const targets: ReturnType<typeof target>[] = [];
  let spray: ReturnType<typeof particles> | undefined;
  let mesh: WebGLBuffer | null = null, meshArray: WebGLVertexArrayObject | null = null, screenArray: WebGLVertexArrayObject | null = null;
  const dispose = () => {
    for (const shader of programs) gl.deleteProgram(shader);
    for (const image of targets) image.dispose();
    spray?.dispose(); gl.deleteBuffer(mesh); gl.deleteVertexArray(meshArray); gl.deleteVertexArray(screenArray);
  };
  try {
    const add = (vertex: string, fragment: string) => { const shader = program(gl, vertex, fragment); programs.push(shader); return shader; };
    const ball = add(ballVertex, ballFragment), spectrum = add(fullscreenVertex, spectrumFragment);
    const blur = add(fullscreenVertex, blurFragment), composite = add(fullscreenVertex, compositeFragment);
    for (let i = 0; i < 3; i++) targets.push(target(gl));
    spray = particles(gl);
    mesh = gl.createBuffer(); meshArray = gl.createVertexArray(); screenArray = gl.createVertexArray();
    if (!mesh || !meshArray || !screenArray) throw new Error("Geometry unavailable");
    const vertices = sphere();
    gl.bindVertexArray(meshArray); gl.bindBuffer(gl.ARRAY_BUFFER, mesh); gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    const location = gl.getAttribLocation(ball, "position");
    gl.enableVertexAttribArray(location); gl.vertexAttribPointer(location, 3, gl.FLOAT, false, 0, 0);
    let width = 0, height = 0;
    let previousTime = 0, noiseTime = 0;
    const bands = new Float32Array(32), wave = new Float32Array(128);
    const scalar = (shader: WebGLProgram, name: string, value: number) => gl.uniform1f(gl.getUniformLocation(shader, name), value);
    const texture = (shader: WebGLProgram, name: string, image: WebGLTexture, unit: number) => {
      gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, image); gl.uniform1i(gl.getUniformLocation(shader, name), unit);
    };
    const screen = (shader: WebGLProgram) => { gl.useProgram(shader); gl.bindVertexArray(screenArray); };
    return {
      render(frame: readonly number[], options: RenderOptions) {
        const palette = options.palette ?? readVisualizerPalette(gl.canvas as HTMLCanvasElement);
        const color = (shader: WebGLProgram, name: string, value: RGB) => gl.uniform3f(gl.getUniformLocation(shader, name), ...value);
        const w = gl.canvas.width, h = gl.canvas.height;
        const smallWidth = Math.max(1, Math.floor(w / 4)), smallHeight = Math.max(1, Math.floor(h / 4));
        if (width !== w || height !== h) {
          targets[0].resize(w, h); targets[1].resize(smallWidth, smallHeight); targets[2].resize(smallWidth, smallHeight);
          width = w; height = h;
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, targets[0].framebuffer); gl.viewport(0, 0, w, h);
        gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
        const time = options.time;
        const intensity = options.intensity * (options.reducedMotion ? .22 : 1);
        const low = frame[0] / 255, mid = frame[1] / 255;
        const { light } = options;
        noiseTime += Math.min(.12, Math.max(0, time - previousTime)) * (.18 + mid * .4);
        previousTime = time;
        if (options.mode === "ball") {
          gl.useProgram(ball); gl.bindVertexArray(meshArray);
          color(ball, "colorA", palette.ball[0]); color(ball, "colorB", palette.ball[1]); color(ball, "colorC", palette.ball[2]);
          scalar(ball, "time", time); scalar(ball, "noiseTime", noiseTime); scalar(ball, "aspect", w / h); scalar(ball, "intensity", intensity);
          gl.uniform2f(gl.getUniformLocation(ball, "levels"), low, mid);
          scalar(ball, "rim", light.rim);
          gl.enable(gl.CULL_FACE); gl.drawArrays(gl.TRIANGLES, 0, vertices.length / 3); gl.disable(gl.CULL_FACE);
        } else if (options.mode === "spray") {
          const level = (low + mid + frame[2] / 255) / 3;
          spray!.draw(time, w / h, intensity, level, options.particleBurst, light, palette);
        } else {
          screen(spectrum);
          color(spectrum, "colorA", palette.bars[0]); color(spectrum, "colorB", palette.bars[1]); color(spectrum, "colorC", palette.bars[2]);
          for (let i = 0; i < 32; i++) bands[i] = (frame[i + 4] || 0) / 255;
          for (let i = 0; i < 128; i++) wave[i] = ((frame[i + 36] ?? 128) - 128) / 127;
          gl.uniform1fv(gl.getUniformLocation(spectrum, "bands"), bands); gl.uniform1fv(gl.getUniformLocation(spectrum, "wave"), wave);
          scalar(spectrum, "aspect", w / h); scalar(spectrum, "intensity", intensity); scalar(spectrum, "time", time);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
        screen(blur); gl.viewport(0, 0, smallWidth, smallHeight);
        gl.bindFramebuffer(gl.FRAMEBUFFER, targets[1].framebuffer); texture(blur, "source", targets[0].texture, 0);
        gl.uniform2f(gl.getUniformLocation(blur, "direction"), 1 / smallWidth, 0); gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindFramebuffer(gl.FRAMEBUFFER, targets[2].framebuffer); texture(blur, "source", targets[1].texture, 0);
        gl.uniform2f(gl.getUniformLocation(blur, "direction"), 0, 1 / smallHeight); gl.drawArrays(gl.TRIANGLES, 0, 3);
        screen(composite); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, w, h);
        texture(composite, "source", targets[0].texture, 0); texture(composite, "bloom", targets[2].texture, 1);
        color(composite, "backgroundColor", palette.background); color(composite, "backgroundGlow", palette.backgroundGlow);
        scalar(composite, "time", time); scalar(composite, "glitch", options.glitch);
        scalar(composite, "glitchSeed", options.glitchSeed);
        scalar(composite, "exposure", light.exposure); scalar(composite, "bloomStrength", light.bloom);
        scalar(composite, "scanlines", options.scanlines ? 1 : 0); gl.drawArrays(gl.TRIANGLES, 0, 3);
      }, dispose,
    };
  } catch (error) { dispose(); throw error; }
}
