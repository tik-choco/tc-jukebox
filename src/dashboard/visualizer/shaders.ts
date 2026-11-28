import { noise } from "./noise";

export const ballVertex = `#version 300 es
precision highp float;
in vec3 position;
uniform float time,noiseTime,aspect,intensity;
uniform vec3 levels;
out vec3 normal;
out float height;
${noise}
void main(){
  float displacement=simplex(position*2.8+vec3(0,noiseTime,noiseTime*.3));
  vec3 p=position*(.85+levels.x*.24*intensity+displacement*(.13+levels.y*.14)*intensity);
  float a=time*.08;mat2 rot=mat2(cos(a),-sin(a),sin(a),cos(a));p.xz=rot*p.xz;
  normal=normalize(p);height=displacement;
  float depth=3.3-p.z;
  gl_Position=vec4(p.xy*2.*vec2(min(1.,1./aspect),min(1.,aspect)),depth-2.,depth);
}`;

export const ballFragment = `#version 300 es
precision highp float;
in vec3 normal;in float height;
uniform vec3 levels;
out vec4 color;
void main(){
  float edge=pow(1.-abs(normal.z),2.3);
  float light=.15+.45*max(dot(normal,normalize(vec3(-1,1,2))),0.);
  vec3 pink=vec3(.88,.08,.43),cyan=vec3(.04,.72,.85),orange=vec3(1.,.28,.07);
  vec3 tint=mix(pink,cyan,smoothstep(-.5,.5,normal.x+height*.5));
  color=vec4(tint*light+tint*edge*(.5+levels.z*.65)+orange*max(height,0.)*.23,1.);
}`;

export const spectrumFragment = `#version 300 es
precision highp float;
in vec2 uv;out vec4 color;
uniform float bands[32],wave[128],aspect,intensity,time;
void main(){
  vec2 p=(uv-.5)*vec2(aspect,1.);
  float x=clamp((uv.x-.09)/.82,0.,.9999)*32.;int band=int(x);
  float height=bands[band]*.35*intensity+.009;
  float bar=step(abs(fract(x)-.5),.32)*step(abs(uv.y-.31),height*.5)*step(.09,uv.x)*step(uv.x,.91);
  p/=min(1.,aspect);
  float angle=atan(p.y-.13,p.x);float phase=(angle+3.14159265)/6.2831853;
  float sampleValue=wave[int(clamp(phase*127.,0.,127.))];
  float ring=1.-smoothstep(.002,.009,abs(length(p-vec2(0,.13))-(.19+sampleValue*.035*intensity)));
  vec3 tint=mix(vec3(.95,.08,.43),vec3(.05,.78,.9),uv.x);
  tint=mix(tint,vec3(1.,.38,.10),smoothstep(.72,.97,uv.x));
  float sweep=.10*pow(.5+.5*cos(angle-time*.55),6.);
  color=vec4(tint*(bar*.65+ring*(.6+sweep)),1.);
}`;

export const blurFragment = `#version 300 es
precision highp float;
in vec2 uv;out vec4 color;
uniform sampler2D source;uniform vec2 direction;
void main(){
  vec3 sum=texture(source,uv).rgb*.227027;
  sum+=(texture(source,uv+direction*1.384615).rgb+texture(source,uv-direction*1.384615).rgb)*.316216;
  sum+=(texture(source,uv+direction*3.230769).rgb+texture(source,uv-direction*3.230769).rgb)*.070270;
  color=vec4(sum,1.);
}`;

export const compositeFragment = `#version 300 es
precision highp float;
in vec2 uv;out vec4 color;
uniform sampler2D source,bloom;
uniform float glitch,time,scanlines;
void main(){
  float block=floor(uv.y*21.);
  float shift=sin(block*51.7+floor(time*15.))*glitch*.018;
  vec2 p=uv+vec2(shift,0);
  vec3 scene=texture(source,p).rgb;
  scene.r=texture(source,p+vec2(glitch*.007,0)).r;
  scene.b=texture(source,p-vec2(glitch*.007,0)).b;
  vec3 glow=texture(bloom,uv).rgb*.45;
  vec3 background=vec3(.026,.013,.065)+vec3(.018,.007,.027)*(1.-length(uv-.5));
  vec3 result=background+(scene+glow)*(.98-scanlines*.025*sin(uv.y*900.+time*.4));
  color=vec4(min(result,vec3(.82)),1.);
}`;
