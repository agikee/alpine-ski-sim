import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

const PhotographicLensShader = {
  uniforms: {
    tDiffuse: { value: null },
    uContrast: { value: 1.032 },
    uVignette: { value: 0.09 },
    uGrain: { value: 0.0032 },
    uTime: { value: 0.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uContrast;
    uniform float uVignette;
    uniform float uGrain;
    uniform float uTime;
    varying vec2 vUv;

    float sensorNoise(vec2 co) {
      return fract(sin(dot(co, vec2(12.9898, 78.233)) + uTime * 3.17) * 43758.5453);
    }

    void main() {
      vec4 tex = texture2D(tDiffuse, vUv);
      vec3 col = tex.rgb;

      // Delicate photographic S-curve around midtones
      col = clamp((col - 0.5) * uContrast + 0.5, 0.0, 1.0);

      // Subtle optical lens corner falloff
      vec2 centered = vUv * 2.0 - 1.0;
      float r2 = dot(centered, centered);
      float vig = 1.0 - smoothstep(0.45, 1.75, r2) * uVignette;
      col *= vig;

      // Ultra-fine digital camera sensor grain (barely perceptible luminance texture)
      float gn = (sensorNoise(gl_FragCoord.xy) - 0.5) * uGrain;
      col = clamp(col + vec3(gn), 0.0, 1.0);

      gl_FragColor = vec4(col, tex.a);
    }
  `,
};

export class PostProcessingPipeline {
  public readonly composer: EffectComposer;
  public readonly renderTarget: THREE.WebGLRenderTarget;
  private readonly bloomPass: UnrealBloomPass;
  private readonly lensPass: ShaderPass;
  private activeDpr: number;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
  ) {
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1.02;

    const dpr = renderer.getPixelRatio() || Math.min(window.devicePixelRatio || 1, 1.6);
    this.activeDpr = dpr;
    const size = renderer.getSize(new THREE.Vector2());
    const width = Math.max(1, Math.floor(size.x * dpr));
    const height = Math.max(1, Math.floor(size.y * dpr));
    const maxSamples = Math.min(2, renderer.capabilities.maxSamples || 0);

    this.renderTarget = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType,
      samples: maxSamples,
    });

    this.composer = new EffectComposer(renderer, this.renderTarget);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(size.x, size.y);

    const renderPass = new RenderPass(scene, camera);
    this.composer.addPass(renderPass);

    // Optical highlight bloom tuned cleanly above diffuse white snow (> 1.18 threshold)
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(size.x, size.y),
      0.085,
      0.34,
      1.18,
    );
    this.composer.addPass(this.bloomPass);

    const outputPass = new OutputPass();
    this.composer.addPass(outputPass);

    this.lensPass = new ShaderPass(PhotographicLensShader);
    this.composer.addPass(this.lensPass);
  }

  public setLightingGrade(mode: 'morning' | 'golden_hour' | 'night'): void {
    this.setCloudGrade(mode === 'night' ? 0.15 : 0.1, mode === 'night');
  }

  public setCloudGrade(cloudCover: number, isNight: boolean): void {
    if (isNight) {
      this.bloomPass.strength = 0.14;
      this.bloomPass.threshold = 1.10;
      this.lensPass.uniforms.uContrast.value = 1.045;
      this.lensPass.uniforms.uVignette.value = 0.13;
    } else {
      const c = Math.max(0, Math.min(1, cloudCover));
      this.bloomPass.strength = 0.085 - c * 0.035;
      this.bloomPass.threshold = 1.18 + c * 0.06;
      this.lensPass.uniforms.uContrast.value = 1.034 - c * 0.055;
      this.lensPass.uniforms.uVignette.value = 0.09;
    }
  }

  public setPixelRatio(dpr: number): void {
    this.activeDpr = dpr;
    this.composer.setPixelRatio(dpr);
    const size = this.renderer.getSize(new THREE.Vector2());
    this.bloomPass.resolution.copy(size);
  }

  public resize(width: number, height: number): void {
    this.composer.setPixelRatio(this.activeDpr);
    this.composer.setSize(width, height);
    this.bloomPass.resolution.set(width, height);
  }

  public render(timeSec: number): void {
    this.lensPass.uniforms.uTime.value = timeSec % 100.0;
    this.composer.render();
  }

  public dispose(): void {
    this.composer.dispose();
    this.renderTarget.dispose();
  }
}
