import * as THREE from 'three';
import { QualityManager } from './QualityManager';

/**
 * Configures a WebGL2 Three.js renderer with Linear working color space,
 * sRGB output encoding, and ACES Filmic tone mapping.
 */
export class Renderer {
  public readonly instance: THREE.WebGLRenderer;
  public readonly gl: WebGL2RenderingContext;
  public readonly canvas: HTMLCanvasElement;
  public readonly supportsFloatRT: boolean;

  private container: HTMLElement;
  private quality: QualityManager;

  constructor(container: HTMLElement, quality: QualityManager) {
    this.container = container;
    this.quality = quality;

    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', {
      antialias: true,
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
    this.supportsFloatRT = Boolean(
      gl.getExtension('EXT_color_buffer_float') ||
        gl.getExtension('EXT_color_buffer_half_float')
    );

    this.instance = new THREE.WebGLRenderer({
      canvas,
      context: gl,
      antialias: true,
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

    this.container.appendChild(this.canvas);
    this.resize();
  }

  public setExposure(exposure: number): void {
    this.instance.toneMappingExposure = exposure;
  }

  public resize(): { width: number; height: number; dpr: number } {
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    const dpr = this.quality.getEffectivePixelRatio();

    this.instance.setPixelRatio(dpr);
    this.instance.setSize(width, height, false);

    return { width, height, dpr };
  }

  public dispose(): void {
    this.instance.dispose();
    if (this.canvas.parentElement === this.container) {
      this.container.removeChild(this.canvas);
    }
  }
}
