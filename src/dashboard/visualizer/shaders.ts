import { noise } from "./noise";

export const ballVertex = `#version 300 es
precision highp float;
in vec3 position;
uniform float time,noiseTime,aspect,intensity;
uniform vec2 levels;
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
uniform float rim;
uniform vec3 colorA,colorB,colorC;
out vec4 color;
void main(){
  float edge=pow(1.-abs(normal.z),2.3);
  float light=.15+.45*max(dot(normal,normalize(vec3(-1,1,2))),0.);
  vec3 pink=colorA,cyan=colorB,orange=colorC;
  vec3 tint=mix(pink,cyan,smoothstep(-.5,.5,normal.x+height*.5));
  color=vec4(tint*light+tint*edge*rim+orange*max(height,0.)*.23,1.);
}`;

export const spectrumFragment = `#version 300 es
precision highp float;
in vec2 uv;out vec4 color;
uniform float bands[32],wave[128],aspect,intensity,time;
uniform vec3 colorA,colorB,colorC;
void main(){
  vec2 p=(uv-.5)*vec2(aspect,1.);
  float x=clamp((uv.x-.09)/.82,0.,.9999)*32.;int band=int(x);
  float height=bands[band]*.35*intensity+.009;
  float bar=step(abs(fract(x)-.5),.32)*step(abs(uv.y-.31),height*.5)*step(.09,uv.x)*step(uv.x,.91);
  p/=min(1.,aspect);
  float angle=atan(p.y-.13,p.x);float phase=(angle+3.14159265)/6.2831853;
  float sampleValue=wave[int(clamp(phase*127.,0.,127.))];
  float ring=1.-smoothstep(.002,.009,abs(length(p-vec2(0,.13))-(.19+sampleValue*.035*intensity)));
  vec3 tint=mix(colorA,colorB,uv.x);
  tint=mix(tint,colorC,smoothstep(.72,.97,uv.x));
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
uniform float glitch,glitchSeed,time,scanlines,exposure,bloomStrength;
uniform vec3 backgroundColor,backgroundGlow;
void main(){
  float block=floor(uv.y*21.);
  float shift=sin(block*51.7+glitchSeed)*.018;
  vec2 p=uv+vec2(shift,0);
  vec3 scene=texture(source,uv).rgb;
  if(glitch>0.){
    vec3 displaced=vec3(texture(source,p+vec2(.007,0)).r,texture(source,p).g,texture(source,p-vec2(.007,0)).b);
    scene=mix(scene,displaced,glitch);
  }
  vec3 glow=texture(bloom,uv).rgb*bloomStrength;
  vec3 background=backgroundColor+backgroundGlow*(1.-length(uv-.5));
  vec3 result=background+(scene+glow)*exposure*(.98-scanlines*.025*sin(uv.y*900.+time*.4));
  color=vec4(min(result,vec3(.82)),1.);
}`;
