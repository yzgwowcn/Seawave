import * as THREE from 'three';
import { QualityManager } from './QualityManager';

export interface WebGLCapabilitiesReport {
  supportsFloatRT: boolean;
  supportsHalfFloatRT: boolean;
  supportsFloatLinear: boolean;
  supportsHalfFloatLinear: boolean;
  maxTextureSize: number;
  max3dTextureSize: number;
  maxFragmentTextureUnits: number;
  maxVertexTextureUnits: number;
  maxCombinedTextureUnits: number;
  fallbackReason: string | null;
}

/**
 * Configures a WebGL2 Three.js renderer with Linear working color space,
 * sRGB output encoding, ACES Filmic tone mapping, hardware capability probing,
 * and context-loss recovery hooks.
 */
export class Renderer {
  public readonly instance: THREE.WebGLRenderer;
  public readonly gl: WebGL2RenderingContext;
  public readonly canvas: HTMLCanvasElement;
  public readonly supportsFloatRT: boolean;
  public readonly capabilities: WebGLCapabilitiesReport;

  private container: HTMLElement;
  private quality: QualityManager;
  private readonly onContextLostBound: (e: Event) => void;
  private readonly onContextRestoredBound: () => void;
  private contextRestoreCb: (() => void) | null = null;

  constructor(container: HTMLElement, quality: QualityManager) {
    this.container = container;
    this.quality = quality;

    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: true,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });

    if (!gl) {
      throw new Error('WebGL2 is required for Seawave Ocean simulation.');
    }
    this.gl = gl;

    this.quality.inspectWebGL(gl);
    const hasColorFloat = Boolean(gl.getExtension('EXT_color_buffer_float'));
    const hasColorHalfFloat = Boolean(
      gl.getExtension('EXT_color_buffer_half_float')
    );
    const hasFloatLinear = Boolean(gl.getExtension('OES_texture_float_linear'));
    // In WebGL2, half-float linear filtering is core!
    const hasHalfFloatLinear = true;
    const maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE) || 2048);
    const max3dTextureSize = Number(
      gl.getParameter(gl.MAX_3D_TEXTURE_SIZE) || 256
    );
    const maxFragmentTextureUnits = Number(
      gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) || 16
    );
    const maxVertexTextureUnits = Number(
      gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) || 16
    );
    const maxCombinedTextureUnits = Number(
      gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) || 32
    );

    // Allow explicit test override (?forceNoFloatRT=1) to verify RGBA8 fallback path (A10)
    const forceNoFloat =
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('forceNoFloatRT') === '1';

    this.supportsFloatRT = !forceNoFloat && (hasColorFloat || hasColorHalfFloat);
    const fallbackReasons: string[] = [];
    if (!this.supportsFloatRT) {
      fallbackReasons.push(
        forceNoFloat
          ? 'RGBA8 encoded fallback (forced test)'
          : 'RGBA8 encoded fallback (no float RT)'
      );
    }
    if (max3dTextureSize < 512) {
      fallbackReasons.push(`3D tex capped (${max3dTextureSize})`);
    }
    if (maxFragmentTextureUnits < 16) {
      fallbackReasons.push(`Tex units=${maxFragmentTextureUnits}`);
    }

    this.capabilities = {
      supportsFloatRT: this.supportsFloatRT,
      supportsHalfFloatRT: !forceNoFloat && (hasColorFloat || hasColorHalfFloat),
      supportsFloatLinear: !forceNoFloat && hasFloatLinear,
      supportsHalfFloatLinear: !forceNoFloat && hasHalfFloatLinear,
      maxTextureSize,
      max3dTextureSize,
      maxFragmentTextureUnits,
      maxVertexTextureUnits,
      maxCombinedTextureUnits,
      fallbackReason:
        fallbackReasons.length > 0 ? fallbackReasons.join('; ') : null,
    };

    this.instance = new THREE.WebGLRenderer({
      canvas,
      context: gl,
      antialias: false,
      powerPreference: 'high-performance',
    });

    this.canvas = this.instance.domElement;
    this.canvas.style.position = 'fixed';
    this.canvas.style.inset = '0';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.display = 'block';
    this.canvas.style.pointerEvents = 'none';

    // Physically based color management: Linear working space -> sRGB display output
    THREE.ColorManagement.enabled = true;
    this.instance.outputColorSpace = THREE.SRGBColorSpace;
    this.instance.toneMapping = THREE.ACESFilmicToneMapping;
    this.instance.toneMappingExposure = 1.0;

    this.onContextLostBound = (e: Event) => {
      e.preventDefault();
    };
    this.onContextRestoredBound = () => {
      this.contextRestoreCb?.();
    };
    this.canvas.addEventListener('webglcontextlost', this.onContextLostBound);
    this.canvas.addEventListener(
      'webglcontextrestored',
      this.onContextRestoredBound
    );

    this.container.appendChild(this.canvas);
    this.resize();
  }

  public onContextRestored(cb: () => void): void {
    this.contextRestoreCb = cb;
  }

  public setExposure(exposure: number): void {
    this.instance.toneMappingExposure = exposure;
  }

  public resize(): { width: number; height: number; dpr: number } {
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    const dpr = this.quality.mobileAuto ? this.quality.budget.ratios(width,height,devicePixelRatio).output : this.quality.getEffectivePixelRatio();

    if(this.instance.getPixelRatio()!==dpr)this.instance.setPixelRatio(dpr);
    this.instance.setSize(width, height, false);

    return { width, height, dpr };
  }

  public dispose(): void {
    this.canvas.removeEventListener('webglcontextlost', this.onContextLostBound);
    this.canvas.removeEventListener(
      'webglcontextrestored',
      this.onContextRestoredBound
    );
    this.instance.dispose();
    if (this.canvas.parentElement === this.container) {
      this.container.removeChild(this.canvas);
    }
  }
}
