/**
 * WebGL Ambient Visual Engine for Sonora.
 *
 * Renders atmospheric background effects derived from album artwork palettes.
 * Modes:
 *   - "aurora": organic fluid auroral ribbons
 *   - "fluid": flowing organic metaball field
 *   - "glow": soft breathing radiant glow
 *   - "cinematic": vignette stage backlight
 *   - "minimal": subtle gradient
 *   - "none": disabled
 *
 * Performance characteristics:
 *   - Throttled to target FPS (default 30 FPS)
 *   - Automatically pauses on tab/window blur or minimize
 *   - Respects prefers-reduced-motion
 */

import type { AmbientVisualMode } from "@/types/music";
import type { ArtworkPalette } from "./color-extractor";
import { isOutOfSight, onSightChange } from "@/lib/window-sight";

const VERTEX_SHADER_SRC = `
  attribute vec2 a_position;
  varying vec2 v_uv;
  void main() {
    v_uv = (a_position + 1.0) * 0.5;
    gl_Position = vec4(a_position, 0.0, 1.0);
  }
`;

const AURORA_FRAGMENT_SRC = `
  precision mediump float;
  varying vec2 v_uv;
  uniform float u_time;
  uniform vec3 u_color_dominant;
  uniform vec3 u_color_vibrant;
  uniform vec3 u_color_secondary;
  uniform vec3 u_color_dark;
  uniform float u_intensity;

  // Simple pseudo noise
  float hash(vec2 p) {
    p = 50.0 * fract(p * 0.3183099 + vec2(0.71, 0.113));
    return -1.0 + 2.0 * fract(16.0 * fract(p.x * p.y * (p.x + p.y)));
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }

  void main() {
    vec2 uv = v_uv;
    float t = u_time * 0.25;

    // Layered wave distortion
    float n1 = noise(uv * 2.5 + vec2(t * 0.5, t * 0.3));
    float n2 = noise(uv * 4.0 - vec2(t * 0.3, t * 0.6) + n1 * 0.6);

    // Wave ribbons
    float ribbon1 = smoothstep(0.1, 0.8, sin(uv.y * 3.14159 + n2 * 1.5 + t * 0.4) * 0.5 + 0.5);
    float ribbon2 = smoothstep(0.2, 0.9, cos(uv.x * 2.5 + n1 * 1.2 - t * 0.3) * 0.5 + 0.5);

    // Blend artwork palette
    vec3 col = mix(u_color_dark, u_color_dominant, uv.y * 0.8 + 0.2);
    col = mix(col, u_color_secondary, ribbon1 * 0.6 * u_intensity);
    col = mix(col, u_color_vibrant, ribbon2 * 0.7 * u_intensity);

    // Soft radial vignette
    float dist = length(uv - 0.5);
    col *= (1.1 - dist * 0.75);

    gl_FragColor = vec4(col, 1.0);
  }
`;

const FLUID_FRAGMENT_SRC = `
  precision mediump float;
  varying vec2 v_uv;
  uniform float u_time;
  uniform vec3 u_color_dominant;
  uniform vec3 u_color_vibrant;
  uniform vec3 u_color_secondary;
  uniform vec3 u_color_dark;
  uniform float u_intensity;

  void main() {
    vec2 uv = v_uv * 2.0 - 1.0;
    float t = u_time * 0.4;

    for (int i = 1; i < 4; i++) {
      float fi = float(i);
      uv.x += 0.3 / fi * sin(fi * 2.0 * uv.y + t * 0.5);
      uv.y += 0.3 / fi * cos(fi * 2.0 * uv.x + t * 0.4);
    }

    float len = length(uv);
    float wave = sin(len * 3.0 - t) * 0.5 + 0.5;

    vec3 col = mix(u_color_dark, u_color_dominant, 0.6);
    col = mix(col, u_color_secondary, wave * 0.5 * u_intensity);
    col = mix(col, u_color_vibrant, pow(wave, 2.0) * 0.6 * u_intensity);

    gl_FragColor = vec4(col, 1.0);
  }
`;

const GLOW_FRAGMENT_SRC = `
  precision mediump float;
  varying vec2 v_uv;
  uniform float u_time;
  uniform vec3 u_color_dominant;
  uniform vec3 u_color_vibrant;
  uniform vec3 u_color_dark;
  uniform float u_intensity;

  void main() {
    vec2 center = vec2(0.5, 0.45);
    float d = length(v_uv - center);
    float pulse = sin(u_time * 0.6) * 0.08 + 0.92;
    float glow = exp(-d * 2.2 * pulse) * u_intensity;

    vec3 col = mix(u_color_dark, u_color_dominant, 0.4);
    col = mix(col, u_color_vibrant, glow);

    gl_FragColor = vec4(col, 1.0);
  }
`;

export const MINIMAL_FRAGMENT_SRC = `
  precision mediump float;
  varying vec2 v_uv;
  uniform float u_time;
  uniform vec3 u_color_dominant;
  uniform vec3 u_color_vibrant;
  uniform vec3 u_color_dark;
  uniform float u_intensity;

  void main() {
    float blend = smoothstep(0.0, 1.0, v_uv.y * 0.7 + v_uv.x * 0.3);
    vec3 col = mix(u_color_dark, u_color_dominant, 0.35 * u_intensity + blend * 0.25);
    col = mix(col, u_color_vibrant, blend * 0.14 * u_intensity);

    gl_FragColor = vec4(col, 1.0);
  }
`;

const CINEMATIC_FRAGMENT_SRC = `
  precision mediump float;
  varying vec2 v_uv;
  uniform float u_time;
  uniform vec3 u_color_dominant;
  uniform vec3 u_color_vibrant;
  uniform vec3 u_color_dark;
  uniform float u_intensity;

  void main() {
    float topGlow = exp(-v_uv.y * 2.0) * 0.3;
    float bottomGlow = exp(-(1.0 - v_uv.y) * 2.5) * 0.4;
    float vignette = 1.0 - length(v_uv - 0.5) * 0.9;

    vec3 col = u_color_dark;
    col = mix(col, u_color_dominant, topGlow * u_intensity);
    col = mix(col, u_color_vibrant, bottomGlow * u_intensity);
    col *= max(0.0, vignette);

    gl_FragColor = vec4(col, 1.0);
  }
`;

const PALETTE_KEYS = ["dominant", "vibrant", "secondary", "dark"] as const;
const PALETTE_CONVERGE_EPSILON = 0.0015;

type PaletteColors = Record<(typeof PALETTE_KEYS)[number], [number, number, number]>;

function clonePaletteColors(src: PaletteColors): PaletteColors {
  return {
    dominant: [...src.dominant],
    vibrant: [...src.vibrant],
    secondary: [...src.secondary],
    dark: [...src.dark],
  };
}

export class AmbientVisualRenderer {
  private canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext | null = null;
  private animationFrameId: number | null = null;
  private frameTimer: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private readonly onWindowResize = () => this.handleResize();
  /** Set while a maximize/restore morph has the renderer paused. */
  private pausedForMorph = false;
  /**
   * The maximize/restore morph hides this canvas anyway; stopping the shader
   * for its half second leaves the GPU to the morph on low-end machines.
   */
  private readonly onWindowMorph = (event: Event) => {
    const active = (event as CustomEvent<{ active: boolean }>).detail?.active;
    if (active) {
      if (this.isRunning) {
        this.pausedForMorph = true;
        this.pause();
      }
    } else if (this.pausedForMorph) {
      this.pausedForMorph = false;
      if (!isOutOfSight()) this.resume();
    }
  };
  private stopWatchingSight: (() => void) | null = null;
  private readonly followSight = () => {
    if (isOutOfSight()) {
      this.pause();
    } else {
      this.resume();
    }
  };
  private isRunning = false;
  /** Set while the GPU has taken the context away (driver reset, sleep); nothing is drawn until it returns. */
  private contextLost = false;
  /**
   * The browser keeps only a handful of WebGL contexts alive and takes back
   * the oldest; preventing the default lets it hand this one back afterwards.
   */
  private readonly onContextLost = (event: Event) => {
    event.preventDefault();
    this.contextLost = true;
    this.pause();
    this.currentProgram = null;
    this.positionBuffer = null;
    this.uniforms = {};
  };
  /** A restored context starts empty: rebuild the buffer and shader, then carry on. */
  private readonly onContextRestored = () => {
    this.contextLost = false;
    this.initBuffers();
    this.setMode(this.mode);
    if (isOutOfSight() || this.pausedForMorph) this.pause();
  };
  private paletteConverged = false;
  /** False while the music is paused; animated modes then hold still once colors settle. */
  private playbackActive = true;
  /** When the loop last stopped, so the shader clock can skip the stopped time. */
  private stoppedAt: number | null = null;
  private mode: AmbientVisualMode = "aurora";
  private targetFps = 30;
  private lastFrameTime = 0;
  private startTime = performance.now();
  private intensity = 0.8;

  // Shader state
  private currentProgram: WebGLProgram | null = null;
  private positionBuffer: WebGLBuffer | null = null;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};

  // Color targets and interpolated currents
  private currentPalette: PaletteColors;
  private targetPalette: PaletteColors;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.gl = canvas.getContext("webgl", {
      alpha: false,
      depth: false,
      stencil: false,
      antialias: false,
      powerPreference: "low-power",
    });

    const initColor: [number, number, number] = [0.1, 0.08, 0.12];
    this.currentPalette = {
      dominant: [...initColor],
      vibrant: [0.65, 0.55, 0.98],
      secondary: [0.79, 0.66, 0.43],
      dark: [0.09, 0.08, 0.11],
    };
    this.targetPalette = clonePaletteColors(this.currentPalette);

    if (this.gl) {
      this.initBuffers();
      this.setMode(this.mode);
      canvas.addEventListener("webglcontextlost", this.onContextLost);
      canvas.addEventListener("webglcontextrestored", this.onContextRestored);
    }

    this.setupListeners();
    this.handleResize();
  }

  private setupListeners(): void {
    window.addEventListener("resize", this.onWindowResize);
    window.addEventListener("sonora:window-morph", this.onWindowMorph);
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.handleResize());
      this.resizeObserver.observe(this.canvas);
    }

    // Pause when app is hidden/minimized
    this.stopWatchingSight = onSightChange(this.followSight);

    // Check reduced motion preference
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (media.matches) {
      this.targetFps = 10;
    }
  }

  private initBuffers(): void {
    if (!this.gl) return;
    const gl = this.gl;
    const vertices = new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]);
    this.positionBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
  }

  private createShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn("[AmbientRenderer] Shader compile error:", gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  private setShaderSource(fragSrc: string): void {
    if (!this.gl) return;
    const gl = this.gl;

    const vert = this.createShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const frag = this.createShader(gl, gl.FRAGMENT_SHADER, fragSrc);
    if (!vert || !frag) {
      if (vert) gl.deleteShader(vert);
      if (frag) gl.deleteShader(frag);
      return;
    }

    const prog = gl.createProgram();
    if (!prog) {
      gl.deleteShader(vert);
      gl.deleteShader(frag);
      return;
    }

    gl.attachShader(prog, vert);
    gl.attachShader(prog, frag);
    gl.linkProgram(prog);
    gl.deleteShader(vert);
    gl.deleteShader(frag);

    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.warn("[AmbientRenderer] Program link error:", gl.getProgramInfoLog(prog));
      gl.deleteProgram(prog);
      return;
    }

    if (this.currentProgram) {
      gl.deleteProgram(this.currentProgram);
    }

    this.currentProgram = prog;
    gl.useProgram(prog);

    // Uniform locations
    this.uniforms = {
      time: gl.getUniformLocation(prog, "u_time"),
      colorDominant: gl.getUniformLocation(prog, "u_color_dominant"),
      colorVibrant: gl.getUniformLocation(prog, "u_color_vibrant"),
      colorSecondary: gl.getUniformLocation(prog, "u_color_secondary"),
      colorDark: gl.getUniformLocation(prog, "u_color_dark"),
      intensity: gl.getUniformLocation(prog, "u_intensity"),
    };

    // Vertex attribute
    const posLoc = gl.getAttribLocation(prog, "a_position");
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
  }

  private isStaticMode(): boolean {
    return this.mode === "minimal" || this.mode === "cinematic";
  }

  /** Static modes never move, and nothing needs to move while the music is paused. */
  private canHoldStill(): boolean {
    return this.isStaticMode() || !this.playbackActive;
  }

  /** Runs frames until new colors settle, for a renderer that is otherwise holding still. */
  private wakeStaticMode(): void {
    this.paletteConverged = false;
    if (this.canHoldStill() && !this.isRunning && this.gl && !isOutOfSight() && !this.pausedForMorph) {
      this.resume();
    }
  }

  /**
   * Follows playback: animated modes keep moving while music plays and freeze
   * on their last frame once paused and settled, then carry on from that frame.
   */
  setPlaybackActive(active: boolean): void {
    if (this.playbackActive === active) return;
    this.playbackActive = active;
    if (active && !this.isRunning && this.gl && !isOutOfSight() && !this.pausedForMorph) {
      this.resume();
    }
  }

  setMode(mode: AmbientVisualMode): void {
    this.mode = mode;
    this.paletteConverged = false;
    // A lost context applies the mode when it is restored.
    if (!this.gl || this.contextLost) return;

    if (mode === "none") {
      this.pause();
      const gl = this.gl;
      gl.clearColor(0.09, 0.08, 0.11, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return;
    }

    switch (mode) {
      case "aurora":
        this.setShaderSource(AURORA_FRAGMENT_SRC);
        break;
      case "fluid":
        this.setShaderSource(FLUID_FRAGMENT_SRC);
        break;
      case "glow":
        this.setShaderSource(GLOW_FRAGMENT_SRC);
        break;
      case "cinematic":
        this.setShaderSource(CINEMATIC_FRAGMENT_SRC);
        break;
      case "minimal":
        this.setShaderSource(MINIMAL_FRAGMENT_SRC);
        break;
    }

    this.resume();
  }

  setPalette(palette: ArtworkPalette): void {
    this.targetPalette = {
      dominant: [
        palette.rgbDominant[0] / 255,
        palette.rgbDominant[1] / 255,
        palette.rgbDominant[2] / 255,
      ],
      vibrant: [
        palette.rgbVibrant[0] / 255,
        palette.rgbVibrant[1] / 255,
        palette.rgbVibrant[2] / 255,
      ],
      secondary: [
        palette.rgbSecondary[0] / 255,
        palette.rgbSecondary[1] / 255,
        palette.rgbSecondary[2] / 255,
      ],
      dark: [
        (palette.rgbDominant[0] * 0.2) / 255,
        (palette.rgbDominant[1] * 0.2) / 255,
        (palette.rgbDominant[2] * 0.2) / 255,
      ],
    };
    // No frames run to fade them in while nobody is looking; be ready with them instead.
    if (isOutOfSight()) this.currentPalette = clonePaletteColors(this.targetPalette);
    this.wakeStaticMode();
  }

  setFpsLimit(fps: 15 | 30 | 60): void {
    this.targetFps = fps;
  }

  setIntensity(intensity: number): void {
    this.intensity = Math.max(0.1, Math.min(1.0, intensity));
    this.wakeStaticMode();
  }

  handleResize(): void {
    // Render at lower internal resolution for massive performance savings on low-end GPUs.
    const cssWidth = this.canvas.clientWidth || window.innerWidth;
    const cssHeight = this.canvas.clientHeight || window.innerHeight;
    const longest = Math.max(1, cssWidth, cssHeight);
    const scale = Math.min(0.4, 640 / longest);
    const width = Math.max(1, Math.floor(cssWidth * scale));
    const height = Math.max(1, Math.floor(cssHeight * scale));

    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
      if (this.gl) {
        this.gl.viewport(0, 0, width, height);
        // A resized canvas is blank. Draw at once, also while a morph has the
        // loop paused, or the page flashes black until the next frame.
        if (!this.contextLost) this.render();
        this.wakeStaticMode();
      }
    }
  }

  resume(): void {
    if (this.isRunning || this.mode === "none" || this.contextLost) return;
    this.isRunning = true;
    this.lastFrameTime = performance.now();
    if (this.stoppedAt !== null) {
      this.startTime += this.lastFrameTime - this.stoppedAt;
      this.stoppedAt = null;
    }
    this.loop();
  }

  pause(): void {
    if (this.isRunning) this.stoppedAt = performance.now();
    this.isRunning = false;
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
    if (this.frameTimer !== null) {
      clearTimeout(this.frameTimer);
      this.frameTimer = null;
    }
  }

  /**
   * Waits until the next frame is due, then asks the display for one. Asking
   * for every frame and returning early from those not wanted still woke the
   * renderer at the screen's own rate: on a 144 Hz panel, nearly five wakeups
   * for each frame actually drawn at the default 30 FPS.
   */
  private scheduleFrame(delay: number): void {
    this.frameTimer = window.setTimeout(() => {
      this.frameTimer = null;
      this.animationFrameId = requestAnimationFrame(this.loop);
    }, Math.max(0, delay));
  }

  private loop = (): void => {
    this.animationFrameId = null;
    if (!this.isRunning) return;

    const now = performance.now();
    const elapsed = now - this.lastFrameTime;
    const interval = 1000 / this.targetFps;

    if (elapsed < interval) {
      this.scheduleFrame(interval - elapsed);
      return;
    }
    this.lastFrameTime = now - (elapsed % interval);

    this.render();
    // Static modes, or any mode while paused, have nothing left to draw once colors settle.
    if (this.gl && this.canHoldStill() && this.paletteConverged) {
      this.pause();
      return;
    }
    this.scheduleFrame(this.lastFrameTime + interval - performance.now());
  };

  private render(): void {
    if (!this.gl || !this.currentProgram || this.mode === "none") return;
    const gl = this.gl;

    // Smoothly lerp colors towards targets and detect convergence for static modes
    const lerpFactor = 0.05;
    let maxDelta = 0;
    for (const key of PALETTE_KEYS) {
      const curr = this.currentPalette[key];
      const targ = this.targetPalette[key];
      for (let i = 0; i < 3; i++) {
        const diff = targ[i] - curr[i];
        const absDiff = diff < 0 ? -diff : diff;
        if (absDiff > maxDelta) maxDelta = absDiff;
        curr[i] = absDiff <= PALETTE_CONVERGE_EPSILON ? targ[i] : curr[i] + diff * lerpFactor;
      }
    }
    this.paletteConverged = maxDelta <= PALETTE_CONVERGE_EPSILON;

    // While stopped the clock stands still, so a frame drawn then matches the last one.
    const time = ((this.stoppedAt ?? performance.now()) - this.startTime) / 1000.0;

    gl.useProgram(this.currentProgram);

    if (this.uniforms.time) gl.uniform1f(this.uniforms.time, time);
    if (this.uniforms.intensity) gl.uniform1f(this.uniforms.intensity, this.intensity);
    if (this.uniforms.colorDominant)
      gl.uniform3fv(this.uniforms.colorDominant, this.currentPalette.dominant);
    if (this.uniforms.colorVibrant)
      gl.uniform3fv(this.uniforms.colorVibrant, this.currentPalette.vibrant);
    if (this.uniforms.colorSecondary)
      gl.uniform3fv(this.uniforms.colorSecondary, this.currentPalette.secondary);
    if (this.uniforms.colorDark)
      gl.uniform3fv(this.uniforms.colorDark, this.currentPalette.dark);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  destroy(): void {
    this.pause();
    window.removeEventListener("resize", this.onWindowResize);
    this.stopWatchingSight?.();
    this.stopWatchingSight = null;
    window.removeEventListener("sonora:window-morph", this.onWindowMorph);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
    if (this.gl && this.currentProgram) {
      this.gl.deleteProgram(this.currentProgram);
    }
    if (this.gl && this.positionBuffer) {
      this.gl.deleteBuffer(this.positionBuffer);
    }
    // Hand the context back now instead of whenever the canvas is collected;
    // each visit to Now Playing makes a new one, and Chromium keeps only a few.
    this.gl?.getExtension("WEBGL_lose_context")?.loseContext();
    this.gl = null;
    this.currentProgram = null;
    this.positionBuffer = null;
  }
}
