// Original tetrahedral simplex gradient noise. Each corner uses a hashed unit gradient.
export const noise = `
vec3 gradient(vec3 p){
  vec3 h=vec3(dot(p,vec3(127.1,311.7,74.7)),dot(p,vec3(269.5,183.3,246.1)),dot(p,vec3(113.5,271.9,124.6)));
  return normalize(sin(h)*43758.5453-floor(sin(h)*43758.5453)-.5);
}
float corner(vec3 cell,vec3 p){float w=max(.6-dot(p,p),0.);return w*w*w*w*dot(gradient(cell),p);}
float simplex(vec3 p){
  vec3 cell=floor(p+dot(p,vec3(1./3.)));
  vec3 a=p-cell+dot(cell,vec3(1./6.));
  vec3 order=step(a.yzx,a.xyz);
  vec3 first=min(order,1.-order.zxy),second=max(order,1.-order.zxy);
  return 36.*(corner(cell,a)+corner(cell+first,a-first+1./6.)+
    corner(cell+second,a-second+1./3.)+corner(cell+1.,a-.5));
}
vec3 potential(vec3 p){return vec3(simplex(p),simplex(p+17.3),simplex(p-9.7));}
vec3 curl(vec3 p){
  float e=.08;
  vec3 dx=potential(p+vec3(e,0,0))-potential(p-vec3(e,0,0));
  vec3 dy=potential(p+vec3(0,e,0))-potential(p-vec3(0,e,0));
  vec3 dz=potential(p+vec3(0,0,e))-potential(p-vec3(0,0,e));
  return vec3(dy.z-dz.y,dz.x-dx.z,dx.y-dy.x)/(2.*e);
}`;
