import * as THREE from 'three';

/**
 * 天空穹顶：渐变天空 + 太阳 + 月亮 + 星星。
 * 颜色全部由 DayNight 通过 uniforms 传入（线性空间），穹顶始终跟随相机。
 */

const VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 mvPosition = modelViewMatrix * vec4( position, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
  // 永远贴在远平面上，不会被任何物体挡住以外的情况裁掉
  gl_Position.z = gl_Position.w * 0.99999;
}
`;

const FRAGMENT = /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uMoonDir;
uniform float uNight;
uniform float uTime;
varying vec3 vDir;

float hash13( vec3 p3 ) {
  p3 = fract( p3 * 0.1031 );
  p3 += dot( p3, p3.zyx + 31.32 );
  return fract( ( p3.x + p3.y ) * p3.z );
}

void main() {
  vec3 d = normalize( vDir );
  float height = max( d.y, 0.0 );
  // 越接近地平线越接近地平线色
  float t = pow( 1.0 - height, 2.2 );
  vec3 col = mix( uZenith, uHorizon, t );

  // 太阳：圆盘 + 大范围的光晕
  float sunDot = max( dot( d, uSunDir ), 0.0 );
  col += uSunColor * ( pow( sunDot, 1200.0 ) * 4.0 + pow( sunDot, 16.0 ) * 0.3 + pow( sunDot, 3.0 ) * 0.06 );

  // 月亮
  float moonDot = dot( d, uMoonDir );
  float moon = smoothstep( 0.99965, 0.99985, moonDot );
  float moonHalo = pow( max( moonDot, 0.0 ), 200.0 ) * 0.12;
  col += vec3( 0.92, 0.95, 1.0 ) * ( moon * 1.6 + moonHalo ) * uNight;

  // 星星：把方向向量切成小格，少数格子里放一颗
  if ( uNight > 0.01 && d.y > 0.0 ) {
    vec3 sp = d * 180.0;
    vec3 cell = floor( sp );
    float h = hash13( cell );
    float bright = step( 0.988, h );
    vec3 jitter = vec3( hash13( cell + 7.1 ), hash13( cell + 13.3 ), hash13( cell + 29.7 ) ) - 0.5;
    vec3 starDir = normalize( cell + 0.5 + jitter * 0.7 );
    float dist = length( d - starDir );
    float star = smoothstep( 0.0022, 0.0004, dist ) * bright;
    float twinkle = 0.65 + 0.35 * sin( uTime * 2.3 + h * 60.0 );
    col += vec3( 0.9, 0.94, 1.0 ) * star * uNight * twinkle * smoothstep( 0.0, 0.25, d.y ) * 1.4;
  }

  gl_FragColor = vec4( col, 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export class Sky {
  readonly mesh: THREE.Mesh;
  readonly uniforms: {
    uZenith: { value: THREE.Color };
    uHorizon: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
    uSunColor: { value: THREE.Color };
    uMoonDir: { value: THREE.Vector3 };
    uNight: { value: number };
    uTime: { value: number };
  };

  constructor(radius = 4000) {
    const geometry = new THREE.SphereGeometry(radius, 32, 16);
    this.uniforms = {
      uZenith: { value: new THREE.Color(0x3f8fe6) },
      uHorizon: { value: new THREE.Color(0xcfe6f5) },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunColor: { value: new THREE.Color(0xfff4e0) },
      uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
      uNight: { value: 0 },
      uTime: { value: 0 },
    };
    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
    });
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.name = 'sky';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1000;
  }

  /** 穹顶跟着相机走 */
  follow(camera: THREE.Camera): void {
    this.mesh.position.set(camera.position.x, 0, camera.position.z);
  }
}
