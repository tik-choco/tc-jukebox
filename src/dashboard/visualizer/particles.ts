import { program } from "./gl";
import { noise } from "./noise";
import type { RenderOptions } from "./types";
import type { VisualizerPalette } from "./palette";

const vertex = `#version 300 es
precision highp float;
in vec4 position;
uniform float time,delta,aspect,intensity,burst,level,update,particleBrightness,visibleCount;
out vec4 nextPosition;
out float brightness;
${noise}
float hash(float p){return fract(sin(p*127.1+311.7)*43758.5453);}
void main(){
  float id=float(gl_VertexID);vec4 p=position;
  if(update>.5){
    p.w-=delta*(.1+level*.15);
    if(p.w<=0.||length(p.xyz)>3.){
      float a=hash(id+time)*6.2831853,z=hash(id+7.)*2.-1.;
      p=vec4(vec3(cos(a)*sqrt(1.-z*z),sin(a)*sqrt(1.-z*z),z)*.15,hash(id+3.)*.8+.2);
    }
    p.xyz+=curl(p.xyz*.9+vec3(time*.08)) * delta*(.08+level*.32)*intensity;
    p.xyz+=normalize(p.xyz+vec3(.001))*burst*delta*.8*intensity;
  }
  nextPosition=p;brightness=particleBrightness*clamp(visibleCount-id,0.,1.);
  float depth=3.5-p.z*.5;
  gl_Position=vec4(p.x/aspect*1.8,p.y*1.8,0.,depth);
  gl_PointSize=2.+hash(id)*2.;
}`;
const fragment = `#version 300 es
precision highp float;
in float brightness;out vec4 color;
uniform vec3 colorA,colorB;
void main(){float d=length(gl_PointCoord-.5);float a=(1.-smoothstep(.12,.5,d))*brightness;
  color=vec4(mix(colorA,colorB,gl_FragCoord.x/1200.),a);}`;

export function particles(gl: WebGL2RenderingContext) {
  const shader = program(gl, vertex, fragment, ["nextPosition"]);
  const feedback = gl.createTransformFeedback();
  const buffers: WebGLBuffer[] = [];
  const arrays: WebGLVertexArrayObject[] = [];
  const count = 8192;
  const initial = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const angle = i * 2.399963;
    const radius = Math.sqrt((i + .5) / count) * 1.5;
    initial.set([Math.cos(angle) * radius, Math.sin(angle) * radius, Math.sin(i * .31) * .5, (i % 97) / 97], i * 4);
  }
  const dispose = () => {
    gl.deleteProgram(shader); gl.deleteTransformFeedback(feedback);
    for (const buffer of buffers) gl.deleteBuffer(buffer);
    for (const array of arrays) gl.deleteVertexArray(array);
  };
  try {
    if (!feedback) throw new Error("Transform feedback unavailable");
    for (let i = 0; i < 2; i++) {
      const buffer = gl.createBuffer(), array = gl.createVertexArray();
      if (buffer) buffers.push(buffer);
      if (array) arrays.push(array);
      if (!buffer || !array) throw new Error("Particle buffer unavailable");
      gl.bindVertexArray(array); gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, initial, gl.DYNAMIC_COPY);
      const location = gl.getAttribLocation(shader, "position");
      gl.enableVertexAttribArray(location); gl.vertexAttribPointer(location, 4, gl.FLOAT, false, 0, 0);
    }
  } catch (error) { dispose(); throw error; }
  let front = 0, previousTime: number | undefined;
  return {
    draw(time: number, aspect: number, intensity: number, level: number, burst: number, light: RenderOptions["light"], palette: VisualizerPalette) {
      gl.useProgram(shader);
      gl.uniform3f(gl.getUniformLocation(shader, "colorA"), ...palette.particles[0]);
      gl.uniform3f(gl.getUniformLocation(shader, "colorB"), ...palette.particles[1]);
      const set = (name: string, value: number) => gl.uniform1f(gl.getUniformLocation(shader, name), value);
      const visibleCount = count * light.particleFraction;
      set("time", time); set("aspect", aspect); set("intensity", intensity); set("level", level); set("burst", burst);
      set("particleBrightness", light.particleBrightness); set("visibleCount", visibleCount);
      set("delta", previousTime === undefined ? 0 : Math.min(.05, Math.max(0, time - previousTime)));
      previousTime = time;
      gl.bindVertexArray(arrays[front]);
      gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, feedback);
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, buffers[1 - front]);
      set("update", 1); gl.enable(gl.RASTERIZER_DISCARD); gl.beginTransformFeedback(gl.POINTS);
      gl.drawArrays(gl.POINTS, 0, count); gl.endTransformFeedback(); gl.disable(gl.RASTERIZER_DISCARD);
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null); gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
      front = 1 - front;
      set("update", 0); gl.bindVertexArray(arrays[front]);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.drawArrays(gl.POINTS, 0, Math.ceil(visibleCount));
      gl.disable(gl.BLEND);
    }, dispose,
  };
}
