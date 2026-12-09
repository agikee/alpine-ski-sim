import type { SkierSimulation } from '../sim/SkierSimulation.ts';
import type { SnowSample } from '../sim/SnowField.ts';
import type { CameraMode, SkierAgent, SkierState } from '../sim/types.ts';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export interface CarveAudioDiagnostics {
  muted: boolean;
  audibleRiderId: number;
  proximity: number;
  turnBite: number;
  carveGain: number;
  carveFreqHz: number;
  cordZipGain: number;
  cordZipFreqHz: number;
  iceScrapeGain: number;
  snowcatGain?: number;
  stereoPan: number;
  surfaceMode: 'silent' | 'corduroy' | 'powder' | 'chalk' | 'slush' | 'ice' | 'hockey_stop';
}

const SILENT_DIAG: CarveAudioDiagnostics = {
  muted: true,
  audibleRiderId: -1,
  proximity: 0,
  turnBite: 0,
  carveGain: 0,
  carveFreqHz: 900,
  cordZipGain: 0,
  cordZipFreqHz: 180,
  iceScrapeGain: 0,
  stereoPan: 0,
  surfaceMode: 'silent',
};

export class AlpineAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private carveFilter: BiquadFilterNode | null = null;
  private carveGain: GainNode | null = null;
  private carvePanner: StereoPannerNode | null = null;
  private iceFilter: BiquadFilterNode | null = null;
  private iceGain: GainNode | null = null;
  private iceChatterOsc: OscillatorNode | null = null;
  private iceChatterGain: GainNode | null = null;
  private cordOsc: OscillatorNode | null = null;
  private cordFilter: BiquadFilterNode | null = null;
  private cordGain: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;

  private muted = true;
  private renderPaused = false;
  private initialized = false;
  private sheaveTimer = 0;
  private smoothedTurnBite = 0;
  private lastAudibleRiderId = -1;
  private prevFocusedAirborne = false;
  private prevFocusedState: SkierState = 'skiing';
  private lastSprayBurstAt = -10;
  private lastDiag: CarveAudioDiagnostics = { ...SILENT_DIAG };

  private readonly snowScratch: SnowSample = {
    corduroy: 0,
    mogulHeight: 0,
    ice: 0,
    carveGroove: 0,
    slush: 0,
    powder: 0,
    crust: 0,
    breakableCrust: 0,
    localDepthCm: 120,
    mogulGradX: 0,
    mogulGradZ: 0,
    friction: 0.042,
    hazardCost: 0,
    surfaceLabel: 'Packed Chalk',
  };

  public unlock(): void {
    if (this.initialized) {
      if (this.ctx && !this.muted && !this.renderPaused && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.28;
      master.connect(ctx.destination);
      this.masterGain = master;

      // Shared 2s white/pink noise buffer
      const bufSize = ctx.sampleRate * 2;
      const noiseBuf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      let b0 = 0;
      let b1 = 0;
      for (let i = 0; i < bufSize; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.996 * b0 + w * 0.055;
        b1 = 0.96 * b1 + w * 0.16;
        data[i] = clamp(b0 + b1 + w * 0.18, -1, 1);
      }
      this.noiseBuf = noiseBuf;

      // 1. High-Alpine Wind Rush
      const windSrc = ctx.createBufferSource();
      windSrc.buffer = noiseBuf;
      windSrc.loop = true;
      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.value = 340;
      windFilter.Q.value = 0.85;
      const windGain = ctx.createGain();
      windGain.gain.value = 0.12;
      windSrc.connect(windFilter);
      windFilter.connect(windGain);
      windGain.connect(master);
      windSrc.start();
      this.windFilter = windFilter;
      this.windGain = windGain;

      // Stereo panner shared across rider edge carve channels
      const panner = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
      if (panner) {
        panner.pan.value = 0;
        panner.connect(master);
      }
      this.carvePanner = panner;
      const carveDest: AudioNode = panner ?? master;

      // 2. Sculpted Snow Shear / Carve Swish
      const carveSrc = ctx.createBufferSource();
      carveSrc.buffer = noiseBuf;
      carveSrc.loop = true;
      const carveFilter = ctx.createBiquadFilter();
      carveFilter.type = 'bandpass';
      carveFilter.frequency.value = 960;
      carveFilter.Q.value = 1.55;
      const carveGain = ctx.createGain();
      carveGain.gain.value = 0.0;
      carveSrc.connect(carveFilter);
      carveFilter.connect(carveGain);
      carveGain.connect(carveDest);
      carveSrc.start();
      this.carveFilter = carveFilter;
      this.carveGain = carveGain;

      // 3. Fresh Groomed Corduroy Rib "Zip" Layer
      const cordOsc = ctx.createOscillator();
      cordOsc.type = 'sawtooth';
      cordOsc.frequency.value = 210;
      const cordFilter = ctx.createBiquadFilter();
      cordFilter.type = 'bandpass';
      cordFilter.frequency.value = 440;
      cordFilter.Q.value = 4.2;
      const cordGain = ctx.createGain();
      cordGain.gain.value = 0.0;
      cordOsc.connect(cordFilter);
      cordFilter.connect(cordGain);
      cordGain.connect(carveDest);
      cordOsc.start();
      this.cordOsc = cordOsc;
      this.cordFilter = cordFilter;
      this.cordGain = cordGain;

      // 4. Hard Blue-Ice Metallic Edge Scrape & Sub-Audio 26 Hz Edge Chatter
      const iceSrc = ctx.createBufferSource();
      iceSrc.buffer = noiseBuf;
      iceSrc.loop = true;
      const iceFilter = ctx.createBiquadFilter();
      iceFilter.type = 'highpass';
      iceFilter.frequency.value = 2150;
      iceFilter.Q.value = 2.6;
      const iceGain = ctx.createGain();
      iceGain.gain.value = 0.0;
      iceSrc.connect(iceFilter);
      iceFilter.connect(iceGain);
      iceGain.connect(carveDest);
      iceSrc.start();
      this.iceFilter = iceFilter;
      this.iceGain = iceGain;

      const iceChatterOsc = ctx.createOscillator();
      iceChatterOsc.type = 'sine';
      iceChatterOsc.frequency.value = 26;
      const iceChatterGain = ctx.createGain();
      iceChatterGain.gain.value = 0.0;
      iceChatterOsc.connect(iceChatterGain);
      iceChatterGain.connect(iceGain.gain);
      iceChatterOsc.start();
      this.iceChatterOsc = iceChatterOsc;
      this.iceChatterGain = iceChatterGain;

      this.initialized = true;
      if (this.renderPaused) void ctx.suspend();
    } catch {
      // Headless or blocked audio context safely ignored
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public toggleMute(): boolean {
    this.muted = !this.muted;
    this.lastDiag.muted = this.muted;
    if (!this.muted) {
      this.unlock();
      if (this.ctx && !this.renderPaused && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(0.28, this.ctx.currentTime, 0.04);
      }
    } else {
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.03);
      }
      if (this.ctx && this.ctx.state === 'running') {
        void this.ctx.suspend();
      }
    }
    return this.muted;
  }

  public setRenderPaused(paused: boolean): void {
    this.renderPaused = paused;
    if (!this.ctx) return;
    if (paused && this.ctx.state === 'running') {
      void this.ctx.suspend();
    } else if (!paused && !this.muted && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  public getDiagnostics(): CarveAudioDiagnostics {
    return { ...this.lastDiag };
  }

  public computeCarveAcoustics(
    sim: SkierSimulation,
    cameraMode: CameraMode,
    camPos: { x: number; y: number; z: number },
    camRight: { x: number; z: number },
    dt: number,
  ): CarveAudioDiagnostics {
    let focusSkier: SkierAgent | null = null;
    let proximity = 0;
    let nearbyActiveCount = 0;

    const isRiderCam = cameraMode === 'follow' || cameraMode === 'ski_pov';
    if (isRiderCam) {
      const candidate = sim.isPlayerRiding()
        ? sim.agents[sim.playerAgentId] ?? null
        : sim.selectedSkierId >= 0
          ? sim.agents[sim.selectedSkierId] ?? null
          : null;
      if (candidate) {
        focusSkier = candidate;
        proximity = 1.0;
      }
    } else {
      const maxRange = cameraMode === 'lift_pov' ? 44 : 92;
      const rangeScale = cameraMode === 'lift_pov' ? 0.65 : 0.88;
      const rangeExp = cameraMode === 'lift_pov' ? 2.0 : 1.8;
      let bestScore = -1;
      let bestDist = Infinity;

      for (let i = 0; i < sim.agents.length; i++) {
        const a = sim.agents[i];
        if (a.airborne || (a.state !== 'skiing' && a.state !== 'hockey_stop') || a.speed < 2.2) continue;
        const dy = (a.y - camPos.y) * 0.85;
        const dist = Math.hypot(a.x - camPos.x, dy, a.z - camPos.z);
        if (dist < 60) nearbyActiveCount++;
        if (dist <= maxRange) {
          const distWeight = Math.pow(clamp(1 - dist / maxRange, 0, 1), rangeExp);
          const edgeActivity = clamp(Math.abs(a.carveLean) * 1.25 + (a.slipIntensity ?? 0), 0, 1.2);
          const score = distWeight * (0.22 + 0.78 * edgeActivity);
          if (score > bestScore) {
            bestScore = score;
            bestDist = dist;
            focusSkier = a;
          }
        }
      }

      if (focusSkier && bestDist <= maxRange) {
        proximity = Math.pow(clamp(1 - bestDist / maxRange, 0, 1), rangeExp) * rangeScale;
      }

      if (cameraMode !== 'lift_pov' && sim.selectedSkierId >= 0) {
        const sel = sim.agents[sim.selectedSkierId];
        if (sel && !sel.airborne && (sel.state === 'skiing' || sel.state === 'hockey_stop') && sel.speed >= 2.2) {
          const selDist = Math.hypot(sel.x - camPos.x, (sel.y - camPos.y) * 0.85, sel.z - camPos.z);
          if (selDist <= 130) {
            const selProx = Math.pow(clamp(1 - selDist / 130, 0, 1), 1.6) * 0.38;
            if (selProx > proximity) {
              proximity = selProx;
              focusSkier = sel;
            }
          }
        }
      }
    }

    const canCarve =
      focusSkier !== null &&
      proximity > 0.005 &&
      !focusSkier.airborne &&
      (focusSkier.state === 'skiing' || focusSkier.state === 'hockey_stop') &&
      focusSkier.speed >= (isRiderCam ? 1.6 : 2.2);

    const snowcatGain = sim.snowcat.active
      ? clamp(
          (1 - Math.hypot(sim.snowcat.x - camPos.x, sim.snowcat.z - camPos.z) / 145) * 0.16,
          0,
          0.16,
        )
      : 0;

    if (!canCarve || !focusSkier) {
      if (dt > 0) {
        this.smoothedTurnBite *= Math.exp(-12 * clamp(dt, 0.001, 0.1));
      } else {
        this.smoothedTurnBite = 0;
      }
      this.lastAudibleRiderId = focusSkier ? focusSkier.id : -1;
      this.prevFocusedAirborne = focusSkier ? Boolean(focusSkier.airborne) : false;
      this.prevFocusedState = focusSkier ? focusSkier.state : 'skiing';

      this.lastDiag = {
        ...SILENT_DIAG,
        muted: this.muted,
        audibleRiderId: this.lastAudibleRiderId,
        proximity: 0,
        turnBite: this.smoothedTurnBite,
        snowcatGain,
      };
      return this.lastDiag;
    }

    if (focusSkier.id !== this.lastAudibleRiderId) {
      this.lastAudibleRiderId = focusSkier.id;
      this.smoothedTurnBite = 0;
    }

    const absLean = Math.abs(focusSkier.carveLean);
    const slip = clamp(
      (focusSkier.slipIntensity ?? 0) +
        Math.abs(Math.sin(focusSkier.boardSlideAngle)) * 0.65 +
        Math.sin(Math.max(0, focusSkier.wedgeAngle)) * 0.5 +
        (focusSkier.state === 'hockey_stop' ? 0.85 : 0),
      0,
      1.35,
    );
    const gLoad = clamp((focusSkier.carveG ?? 0) * 0.45, 0, 0.8);
    const rawEngagement =
      smoothstep(0.06, 0.38, Math.max(absLean, slip * 0.72)) *
      (0.45 + 0.55 * clamp(absLean * 1.35 + slip * 0.65 + gLoad, 0, 1.25));

    if (dt > 0) {
      const rate = rawEngagement > this.smoothedTurnBite ? 18 : 11;
      const alpha = 1 - Math.exp(-rate * clamp(dt, 0.001, 0.1));
      this.smoothedTurnBite += (rawEngagement - this.smoothedTurnBite) * alpha;
    } else {
      this.smoothedTurnBite = rawEngagement;
    }

    const snow = sim.snowField.sampleSnowInto(focusSkier.x, focusSkier.z, this.snowScratch);
    const speedNorm = clamp((focusSkier.speed - 1.6) / 17.5, 0, 1);
    const turnBite = clamp(this.smoothedTurnBite, 0, 1.2);
    const carveEff = clamp(turnBite + slip * 0.16, 0, 1.25);
    const crowdBoost = nearbyActiveCount >= 2 ? Math.min(0.22, (nearbyActiveCount - 1) * 0.045) : 0;

    const isPlayerFocus = sim.isPlayerRiding() && focusSkier.id === sim.playerAgentId;
    const playerGExcess = isPlayerFocus ? clamp((focusSkier.carveG ?? 1.0) - 1.0, 0, 1.8) : 0;
    const playerBrakeBoost = isPlayerFocus && focusSkier.state === 'hockey_stop' ? 1.32 : 1.0;
    const playerCarveGainBoost = isPlayerFocus ? 1.0 + playerGExcess * 0.34 : 1.0;
    const playerCarveFreqShift = isPlayerFocus ? playerGExcess * 320 + (focusSkier.state === 'hockey_stop' ? 240 : 0) : 0;

    const boardPitchScale = focusSkier.equipment === 'snowboard' ? 0.84 : 1.0;
    let carveFreqHz = (820 + speedNorm * 820 + turnBite * 580 + playerCarveFreqShift) * boardPitchScale;
    let carveGain =
      proximity *
      speedNorm *
      carveEff *
      (1 - snow.ice * 0.45) *
      (0.26 + crowdBoost * 0.18) *
      playerCarveGainBoost;
    let surfaceMode: CarveAudioDiagnostics['surfaceMode'] = 'chalk';

    if (focusSkier.state === 'hockey_stop') {
      surfaceMode = 'hockey_stop';
      carveFreqHz = 1150 + speedNorm * 850 + turnBite * 380 + playerCarveFreqShift;
      carveGain = proximity * speedNorm * Math.max(0.55, carveEff) * 0.25 * playerBrakeBoost;
    } else if (snow.powder > 0.35) {
      surfaceMode = 'powder';
      carveFreqHz = 360 + speedNorm * 280 + turnBite * 180 + playerCarveFreqShift * 0.45;
      carveGain = (proximity * speedNorm * carveEff * 0.21 + crowdBoost * 0.06) * playerCarveGainBoost;
    } else if (snow.slush > 0.3) {
      surfaceMode = 'slush';
      carveFreqHz = 780 + speedNorm * 520 + turnBite * 340 + playerCarveFreqShift * 0.65;
      carveGain = (proximity * speedNorm * carveEff * 0.24 + crowdBoost * 0.06) * playerCarveGainBoost;
    } else if (snow.ice > 0.35 || snow.crust > 0.45) {
      surfaceMode = 'ice';
    } else if (snow.corduroy > 0.32) {
      surfaceMode = 'corduroy';
    }

    let cordZipFreqHz = 180;
    let cordZipGain = 0;
    if (snow.corduroy > 0.32 && snow.powder < 0.35 && focusSkier.speed > 4.0) {
      cordZipFreqHz = clamp(
        (focusSkier.speed / 0.19) * (0.32 + 0.55 * Math.sin(Math.min(1.2, absLean + 0.15))) + playerGExcess * 45,
        115,
        490,
      );
      cordZipGain = proximity * speedNorm * turnBite * snow.corduroy * (1 - snow.powder * 0.8) * 0.052 * playerCarveGainBoost;
    }

    let iceScrapeGain = 0;
    if (snow.ice > 0.2 || snow.crust > 0.28 || focusSkier.state === 'hockey_stop') {
      const iceFactor = Math.max(snow.ice, snow.crust * 0.65, focusSkier.state === 'hockey_stop' ? 0.85 : 0);
      iceScrapeGain =
        proximity * speedNorm * (0.35 + 0.65 * turnBite) * iceFactor * 0.24 * playerBrakeBoost * (1 + playerGExcess * 0.2);
    }

    const dx = focusSkier.x - camPos.x;
    const dz = focusSkier.z - camPos.z;
    const distXZ = Math.max(8, Math.hypot(dx, dz));
    const panScale = isRiderCam ? 0.35 : 0.85;
    const stereoPan = clamp(((dx * camRight.x + dz * camRight.z) / distXZ) * panScale, -0.85, 0.85);

    this.lastDiag = {
      muted: this.muted,
      audibleRiderId: focusSkier.id,
      proximity,
      turnBite,
      carveGain: clamp(carveGain, 0, 0.35),
      carveFreqHz,
      cordZipGain: clamp(cordZipGain, 0, 0.08),
      cordZipFreqHz,
      iceScrapeGain: clamp(iceScrapeGain, 0, 0.3),
      snowcatGain,
      stereoPan,
      surfaceMode,
    };
    return this.lastDiag;
  }

  public update(
    sim: SkierSimulation,
    cameraMode: CameraMode,
    camPos: { x: number; y: number; z: number },
    camRight: { x: number; z: number },
    dt: number,
  ): void {
    const prevAir = this.prevFocusedAirborne;
    const prevState = this.prevFocusedState;
    const prevId = this.lastAudibleRiderId;

    const diag = this.computeCarveAcoustics(sim, cameraMode, camPos, camRight, dt);
    const rider = diag.audibleRiderId >= 0 ? sim.agents[diag.audibleRiderId] ?? null : null;

    const sameRider = rider !== null && rider.id === prevId;
    const curAir = Boolean(rider?.airborne);
    const curState = rider?.state ?? 'skiing';

    if (this.initialized && this.ctx && !this.muted && !this.renderPaused && this.ctx.state === 'running') {
      const now = this.ctx.currentTime;

      // Wind shifts smoothly with elevation, live ridge gusts, and apparent rider speed in Follow/1st-person POV
      const altFactor = clamp(camPos.y / 210, 0.2, 1.0);
      const isRiderCam = cameraMode === 'follow' || cameraMode === 'ski_pov';
      const riderSpeedNorm = isRiderCam && rider ? clamp((rider.speed - 4.0) / 20.0, 0, 1) : 0;
      const windNorm = clamp((sim.conditions.snapshot.currentPoint.summitWindKmh ?? 20) / 70, 0, 1);
      if (this.windFilter && this.windGain) {
        this.windFilter.frequency.setTargetAtTime(240 + altFactor * 280 + windNorm * 220 + riderSpeedNorm * 340, now, 0.12);
        this.windGain.gain.setTargetAtTime(0.05 + altFactor * 0.09 + windNorm * 0.11 + riderSpeedNorm * 0.14, now, 0.12);
      }

      if (this.carvePanner) {
        this.carvePanner.pan.setTargetAtTime(diag.stereoPan, now, 0.05);
      }

      if (this.carveGain && this.carveFilter) {
        this.carveGain.gain.setTargetAtTime(diag.carveGain, now, 0.045);
        this.carveFilter.frequency.setTargetAtTime(diag.carveFreqHz, now, 0.055);
      }

      if (this.cordOsc && this.cordFilter && this.cordGain) {
        this.cordOsc.frequency.setTargetAtTime(diag.cordZipFreqHz, now, 0.045);
        this.cordFilter.frequency.setTargetAtTime(diag.cordZipFreqHz * 2.2, now, 0.05);
        this.cordGain.gain.setTargetAtTime(diag.cordZipGain, now, 0.045);
      }

      if (this.iceGain && this.iceFilter && this.iceChatterGain && this.iceChatterOsc) {
        this.iceGain.gain.setTargetAtTime(diag.iceScrapeGain, now, 0.04);
        this.iceFilter.frequency.setTargetAtTime(1950 + diag.iceScrapeGain * 2200, now, 0.06);
        this.iceChatterGain.gain.setTargetAtTime(diag.iceScrapeGain * 0.28, now, 0.05);
        this.iceChatterOsc.frequency.setTargetAtTime(22 + clamp(diag.iceScrapeGain / 0.25, 0, 1) * 14, now, 0.08);
      }

      // One-shot transient bursts for sudden hockey-stop sprays, ollie launches & ski landings.
      // Note: diag.proximity is 0 when airborne so continuous edge audio stays silent; use live rider-cam proximity for launch whoosh.
      const transientProximity = Math.max(diag.proximity, isRiderCam && rider ? 1.0 : 0);
      if (sameRider && rider && transientProximity > 0.15) {
        if (prevState !== 'hockey_stop' && curState === 'hockey_stop' && now - this.lastSprayBurstAt > 0.45) {
          this.lastSprayBurstAt = now;
          this.triggerSprayBurst(transientProximity, diag.surfaceMode === 'powder');
        }
        if (!prevAir && curAir) {
          this.triggerOllieWhoosh(transientProximity);
        }
        if (prevAir && !curAir) {
          this.triggerLandingThud(transientProximity);
        }
      }

      // Subtle lift tower sheave roller click every ~5.8s in Lift POV
      if (cameraMode === 'lift_pov') {
        this.sheaveTimer += dt;
        if (this.sheaveTimer >= 5.8) {
          this.sheaveTimer = 0;
          this.triggerSheaveClick();
        }
      }
    }

    this.prevFocusedAirborne = curAir;
    this.prevFocusedState = curState;
  }

  private triggerSprayBurst(proximity: number, isPowder: boolean): void {
    if (!this.ctx || !this.noiseBuf || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(isPowder ? 680 : 1480, now);
    bp.frequency.exponentialRampToValueAtTime(isPowder ? 380 : 920, now + 0.34);
    bp.Q.value = 1.2;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(clamp(0.18 * proximity, 0.01, 0.22), now + 0.03);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.carvePanner ?? this.masterGain);
    src.start(now, Math.random() * 1.2);
    src.stop(now + 0.4);
  }

  private triggerOllieWhoosh(proximity: number): void {
    if (!this.ctx || !this.noiseBuf || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(420, now);
    bp.frequency.exponentialRampToValueAtTime(1180, now + 0.16);
    bp.Q.value = 1.6;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(clamp(0.11 * proximity, 0.01, 0.14), now + 0.04);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.carvePanner ?? this.masterGain);
    src.start(now, Math.random() * 1.1);
    src.stop(now + 0.24);
  }

  private triggerLandingThud(proximity: number): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.12);
    g.gain.setValueAtTime(clamp(0.16 * proximity, 0.01, 0.18), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    osc.connect(g);
    g.connect(this.carvePanner ?? this.masterGain);
    osc.start(now);
    osc.stop(now + 0.15);
  }

  private triggerSheaveClick(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(145, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.08);
    g.gain.setValueAtTime(0.08, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.1);
  }
}
