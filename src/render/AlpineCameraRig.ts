import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { ResortSectorTerrain } from '../sim/ResortSectorTerrain.ts';
import type { InterpolatedAgentPose, SkierSimulation } from '../sim/SkierSimulation.ts';
import type { CameraMode, SkierAgent } from '../sim/types.ts';
import { computeLiftPovPose, computeSafeCrestPose, computeSafeOverviewPose, ensureClearSightlineY } from './cameraFraming.ts';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export class AlpineCameraRig {
  public readonly controls: OrbitControls;
  private mode: CameraMode = 'drone';
  private followPos = new THREE.Vector3(-45, 95, 110);
  private followLook = new THREE.Vector3(0, 58, 10);
  private readonly followGoalPos = new THREE.Vector3();
  private readonly followGoalLook = new THREE.Vector3();
  private liftPovChairIdx = 4;
  private tweenActive = false;
  private snowcatTrackActive = false;
  private readonly tweenCamGoal = new THREE.Vector3();
  private readonly tweenTargetGoal = new THREE.Vector3();
  private readonly pressedKeys = new Set<string>();
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onKeyUpBound: (e: KeyboardEvent) => void;
  private readonly onWindowBlurBound: () => void;
  private readonly poseScratch: InterpolatedAgentPose = {
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    carveLean: 0,
    headYaw: 0,
    boardSlideAngle: 0,
  };
  private readonly povWorldUp = new THREE.Vector3(0, 1, 0);
  private readonly povUpVec = new THREE.Vector3(0, 1, 0);
  private readonly povNormVec = new THREE.Vector3(0, 1, 0);
  private readonly povFwdVec = new THREE.Vector3(0, 0, 1);
  private readonly povRightVec = new THREE.Vector3(1, 0, 0);
  private readonly povTargetPos = new THREE.Vector3();
  private readonly povLookGoal = new THREE.Vector3();
  private readonly povNScratch = { x: 0, y: 1, z: 0 };
  private lastPovAgentId = -1;
  private lastPovRumbleAmp = 0;
  private wasPlayerLapFinished = false;
  private readonly baseFov: number;

  constructor(
    public readonly camera: THREE.PerspectiveCamera,
    domElement: HTMLElement,
  ) {
    this.baseFov = camera.fov;
    this.controls = new OrbitControls(camera, domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.screenSpacePanning = false;
    this.controls.panSpeed = 1.15;
    this.controls.maxPolarAngle = Math.PI * 0.485;
    this.controls.minDistance = 16;
    this.controls.maxDistance = 490;
    this.controls.addEventListener('start', () => {
      this.tweenActive = false;
      this.snowcatTrackActive = false;
    });

    const isNavKey = (code: string): boolean =>
      code === 'KeyW' ||
      code === 'KeyA' ||
      code === 'KeyS' ||
      code === 'KeyD' ||
      code === 'KeyQ' ||
      code === 'KeyE' ||
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight';

    this.onKeyDownBound = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const tgt = e.target as Element | null;
      if (tgt && tgt.closest('input, textarea, select, button, a')) return;
      if (isNavKey(e.code)) {
        if (e.code.startsWith('Arrow')) e.preventDefault();
        this.pressedKeys.add(e.code);
      }
    };
    this.onKeyUpBound = (e: KeyboardEvent) => {
      if (isNavKey(e.code)) this.pressedKeys.delete(e.code);
    };
    this.onWindowBlurBound = () => {
      this.pressedKeys.clear();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onKeyDownBound);
      window.addEventListener('keyup', this.onKeyUpBound);
      window.addEventListener('blur', this.onWindowBlurBound);
    }

    this.resetDroneView();
  }

  public dispose(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onKeyDownBound);
      window.removeEventListener('keyup', this.onKeyUpBound);
      window.removeEventListener('blur', this.onWindowBlurBound);
    }
    this.controls.dispose();
  }

  public isTransitioning(): boolean {
    return this.tweenActive || this.snowcatTrackActive || this.pressedKeys.size > 0;
  }

  public getMode(): CameraMode {
    return this.mode;
  }

  public setMode(mode: CameraMode, sim?: SkierSimulation): void {
    this.tweenActive = false;
    this.snowcatTrackActive = false;
    this.mode = mode;
    this.controls.enabled = mode === 'drone' || mode === 'crest_cctv' || mode === 'whole_resort';
    this.controls.maxDistance = 490;
    if (mode !== 'ski_pov') {
      this.camera.up.set(0, 1, 0);
      this.lastPovAgentId = -1;
    }

    if (mode === 'drone') {
      this.resetDroneView(sim);
    } else if (mode === 'crest_cctv') {
      const pose = computeSafeCrestPose(sim?.sectorTerrain);
      this.camera.position.set(pose.camX, pose.camY, pose.camZ);
      this.controls.target.set(pose.targetX, pose.targetY, pose.targetZ);
      this.controls.update();
    } else if (mode === 'follow' && sim) {
      const target = this.resolveFollowSkier(sim);
      if (target) {
        this.computeFollowGoals(sim, target, this.followPos, this.followLook);
        this.camera.position.copy(this.followPos);
        this.camera.lookAt(this.followLook);
      }
    } else if (mode === 'ski_pov' && sim) {
      const target = this.resolveFollowSkier(sim);
      if (target) {
        this.lastPovAgentId = target.id;
        this.computePovGoals(sim, target, 1);
        this.followPos.copy(this.povTargetPos);
        this.followLook.copy(this.povLookGoal);
        this.camera.up.copy(this.povUpVec);
        this.camera.position.copy(this.followPos);
        this.camera.lookAt(this.followLook);
      }
    } else if (mode === 'lift_pov' && sim) {
      const ascending =
        sim.lift.chairs.find((c) => c.ascending && c.s >= 0.14 && c.s <= 0.34) ??
        sim.lift.chairs.find((c) => c.ascending && c.s > 0.06 && c.s < 0.40);
      if (ascending) this.liftPovChairIdx = ascending.index;
    }
  }

  private computeFollowGoals(
    sim: SkierSimulation,
    pose: Pick<InterpolatedAgentPose, 'x' | 'y' | 'z' | 'yaw'>,
    outPos: THREE.Vector3,
    outLook: THREE.Vector3,
  ): void {
    if (sim.isPlayerLapFinished()) {
      // Pull cleanly up and off-axis from the base lift terminal roof so Run Complete frames the rider & mountain.
      const liftDx = sim.lift.summitX - sim.lift.baseX;
      const liftDz = sim.lift.summitZ - sim.lift.baseZ;
      const liftLen = Math.hypot(liftDx, liftDz) || 1;
      const upX = liftDx / liftLen;
      const upZ = liftDz / liftLen;
      const sideX = -upZ;
      const sideZ = upX;
      const sideSign = (pose.x - sim.lift.baseX) * sideX + (pose.z - sim.lift.baseZ) * sideZ >= 0 ? 1 : -1;
      let finishCamX = pose.x + upX * 20.0 + sideX * sideSign * 14.5;
      let finishCamZ = pose.z + upZ * 20.0 + sideZ * sideSign * 14.5;
      // Guarantee camera sits clear of the base lift terminal footprint
      const distBase = Math.hypot(finishCamX - sim.lift.baseX, finishCamZ - sim.lift.baseZ);
      if (distBase < 16.0) {
        finishCamX = sim.lift.baseX + upX * 22.0 + sideX * sideSign * 16.0;
        finishCamZ = sim.lift.baseZ + upZ * 22.0 + sideZ * sideSign * 16.0;
      }
      const finishCamY = ensureClearSightlineY(
        (x, z) => sim.getElevationAt(x, z),
        finishCamX,
        finishCamZ,
        pose.x,
        pose.y + 1.4,
        pose.z,
        Math.max(pose.y + 10.5, sim.getElevationAt(finishCamX, finishCamZ) + 7.5),
        7.5,
        3.5,
      );
      outPos.set(finishCamX, finishCamY, finishCamZ);
      outLook.set(pose.x, pose.y + 1.4, pose.z);
      return;
    }

    const fx = Math.sin(pose.yaw);
    const fz = Math.cos(pose.yaw);
    const spectating = !sim.isPlayerRiding();
    const camScale = sim.sectorTerrain ? Math.max(0.65, sim.sectorTerrain.spec.worldUnitsPerMeter) : 1.0;
    const camBack = (spectating ? 10.2 : 8.8) * camScale;
    let desiredCamX = pose.x - fx * camBack;
    let desiredCamZ = pose.z - fz * camBack;
    // Keep Follow Cam safely out of treeline & central island trunks!
    const camTrail = sim.getTrailInfoAt(desiredCamX, desiredCamZ);
    let treeLiftY = 0;
    if ((camTrail.outsidePisteDist ?? 0) > -3.5) {
      const pull = Math.min(1, ((camTrail.outsidePisteDist ?? 0) + 3.5) / 10.0);
      desiredCamX += (camTrail.nearestCenterX - desiredCamX) * pull * 0.72;
      treeLiftY = pull * 2.4;
    }
    // Keep chase camera clear of lift terminal canopies (e.g. summit drop-in on portrait mobile)
    let terminalMinY = -Infinity;
    const lifts = sim.getAllLifts();
    const isInsideTerminal = (cx: number, cz: number): number => {
      for (let li = 0; li < lifts.length; li++) {
        const terms = lifts[li].terminals;
        for (let ti = 0; ti < terms.length; ti++) {
          const term = terms[ti];
          if (Math.abs(cx - term.x) < term.extentX + 2.2 && Math.abs(cz - term.z) < term.extentZ + 2.2) {
            return term.top + 1.85;
          }
        }
      }
      return -Infinity;
    };
    if (isInsideTerminal(desiredCamX, desiredCamZ) > -Infinity) {
      const dx0 = desiredCamX - pose.x;
      const dz0 = desiredCamZ - pose.z;
      let cleared = false;
      for (const frac of [0.85, 0.72, 0.60, 0.48, 0.38]) {
        const tx = pose.x + dx0 * frac;
        const tz = pose.z + dz0 * frac;
        if (isInsideTerminal(tx, tz) === -Infinity) {
          desiredCamX = tx;
          desiredCamZ = tz;
          cleared = true;
          break;
        }
      }
      if (!cleared) {
        terminalMinY = isInsideTerminal(desiredCamX, desiredCamZ);
      }
    }
    const groundAtCam = sim.getElevationAt(desiredCamX, desiredCamZ);
    const desiredCamY = Math.max(pose.y + (spectating ? 4.1 : 3.7) + treeLiftY, groundAtCam + 2.5, terminalMinY);
    outPos.set(desiredCamX, desiredCamY, desiredCamZ);

    const lookAhead = spectating ? 11.5 : 13.0;
    const lookX = pose.x + fx * lookAhead;
    const lookZ = pose.z + fz * lookAhead;
    const lookGroundY = sim.getElevationAt(lookX, lookZ);
    // Keep the full rider & skis comfortably above the bottom forecast dock when spectating
    // and keep ski tips fully inside the lower frame while actively riding.
    const lookY = spectating
      ? Math.min(pose.y + 0.1, lookGroundY + 0.85)
      : Math.min(pose.y + 0.55, lookGroundY + 1.15);
    outLook.set(lookX, lookY, lookZ);
  }

  public getActiveFollowAgentId(sim: SkierSimulation): number {
    return this.resolveFollowSkier(sim)?.id ?? -1;
  }

  public getLastPovRumbleForTest(): number {
    return this.lastPovRumbleAmp;
  }

  private computePovGoals(
    sim: SkierSimulation,
    target: SkierAgent,
    interpAlpha: number,
  ): void {
    const agentIdx =
      target.id >= 0 && sim.agents[target.id] === target ? target.id : sim.agents.indexOf(target);
    const pose =
      agentIdx >= 0 ? sim.getInterpolatedAgentPoseInto(agentIdx, interpAlpha, this.poseScratch) : target;
    const n = sim.getNormalAtInto(pose.x, pose.z, this.povNScratch);
    this.povNormVec.set(n.x, n.y, n.z).normalize();

    const aimYaw = pose.yaw + pose.headYaw * 0.35;
    const hx = Math.sin(aimYaw);
    const hz = Math.cos(aimYaw);
    const dotHN = hx * this.povNormVec.x + hz * this.povNormVec.z;
    this.povFwdVec
      .set(hx - this.povNormVec.x * dotHN, -this.povNormVec.y * dotHN, hz - this.povNormVec.z * dotHN)
      .normalize();
    this.povRightVec.crossVectors(this.povFwdVec, this.povNormVec).normalize();

    // Tactile helmet-cam micro-rumble over mogul troughs and glare-ice chatter (weightless 0 while airborne)
    let rumbleVert = 0;
    let rumbleLat = 0;
    let rumbleRoll = 0;
    this.lastPovRumbleAmp = 0;
    if (!target.airborne && target.speed > 3.0 && (target.state === 'skiing' || target.state === 'hockey_stop')) {
      const speedNorm = clamp((target.speed - 3.0) / 14.0, 0, 1);
      const mogulAbs = Math.abs(sim.snowField.sampleMogulHeightFast(pose.x, pose.z));
      const mogulIntensity = clamp((mogulAbs - 0.04) / 0.24, 0, 1) * speedNorm;
      const iceVal = target.snowIce ?? 0;
      const edgeLoad = clamp(Math.abs(pose.carveLean) * 1.1 + (target.slipIntensity ?? 0) * 0.75, 0.2, 1.35);
      const iceIntensity = clamp((iceVal - 0.22) / 0.58, 0, 1) * edgeLoad * speedNorm;
      const t = sim.simTime;
      const mogulJolt = (Math.sin(t * 17.5 + target.id) * 0.65 + Math.sin(t * 27.3) * 0.35) * mogulIntensity * 0.068;
      const iceChatter = Math.sin(t * 34.0 + target.id * 2.1) * iceIntensity * 0.036;
      rumbleVert = mogulJolt + Math.abs(iceChatter) * 0.35;
      rumbleLat = iceChatter + Math.cos(t * 14.2) * mogulIntensity * 0.028;
      rumbleRoll = iceChatter * 0.55 + Math.sin(t * 19.0) * mogulIntensity * 0.025;
      this.lastPovRumbleAmp = mogulIntensity * 0.068 + iceIntensity * 0.036;
    }

    const eyeH =
      (target.archetype === 'snake_kid' ? 1.18 : 1.54) *
      (target.archetype === 'tucker' ? 0.78 : target.archetype === 'mogulist' ? 0.90 : 0.95);
    this.povTargetPos.set(
      pose.x + this.povNormVec.x * (eyeH + rumbleVert) + this.povFwdVec.x * 0.22 + this.povRightVec.x * rumbleLat,
      pose.y + this.povNormVec.y * (eyeH + rumbleVert) + this.povFwdVec.y * 0.22 + this.povRightVec.y * rumbleLat,
      pose.z + this.povNormVec.z * (eyeH + rumbleVert) + this.povFwdVec.z * 0.22 + this.povRightVec.z * rumbleLat,
    );
    const lookDist = 18.0;
    this.povLookGoal.set(
      this.povTargetPos.x + this.povFwdVec.x * lookDist - this.povNormVec.x * (2.85 - rumbleVert * 2.4),
      this.povTargetPos.y + this.povFwdVec.y * lookDist - this.povNormVec.y * (2.85 - rumbleVert * 2.4),
      this.povTargetPos.z + this.povFwdVec.z * lookDist - this.povNormVec.z * (2.85 - rumbleVert * 2.4),
    );

    const bank = clamp(pose.carveLean * 0.24 + rumbleRoll, -0.25, 0.25);
    this.povUpVec
      .copy(this.povNormVec)
      .multiplyScalar(0.65)
      .addScaledVector(this.povWorldUp, 0.35)
      .addScaledVector(this.povRightVec, -bank)
      .normalize();
  }

  private computeOverviewPose(sim?: SkierSimulation) {
    return computeSafeOverviewPose(sim?.sectorTerrain);
  }

  public frameResort(bounds: THREE.Box3, fromBase?: THREE.Vector2): void {
    this.setMode('whole_resort');
    const centre = bounds.getCenter(new THREE.Vector3());
    const radius = bounds.getSize(new THREE.Vector3()).length() / 2;
    const vertical = THREE.MathUtils.degToRad(this.camera.fov / 2);
    const halfFov = Math.min(vertical, Math.atan(Math.tan(vertical) * this.camera.aspect));
    const distance = 1.04 * radius / Math.sin(halfFov);
    this.controls.maxDistance = distance * 1.5;
    this.camera.far = Math.max(2200, distance * 2 + radius);
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(centre);
    this.camera.position.set(fromBase?.x ?? 0, 0.95, fromBase?.y ?? 1).normalize().multiplyScalar(distance).add(centre);
    this.controls.update();
  }

  public resetDroneView(sim?: SkierSimulation): void {
    this.tweenActive = false;
    this.snowcatTrackActive = false;
    const pose = this.computeOverviewPose(sim);
    this.camera.position.set(pose.camX, pose.camY, pose.camZ);
    this.controls.target.set(pose.targetX, pose.targetY, pose.targetZ);
    this.controls.update();
  }

  /** Smoothly ease back to the panoramic sector overview without snapping. */
  public smoothResetDroneView(sim?: SkierSimulation): void {
    this.mode = 'drone';
    this.controls.enabled = true;
    this.snowcatTrackActive = false;
    const pose = this.computeOverviewPose(sim);
    this.tweenCamGoal.set(pose.camX, pose.camY, pose.camZ);
    this.tweenTargetGoal.set(pose.targetX, pose.targetY, pose.targetZ);
    this.tweenActive = true;
  }

  /** Frame a chosen sector trail from its downhill/inward flank, interruptible by pointer orbit. */
  public focusOnTrail(sector: ResortSectorTerrain, trailIdx: number, immediate = false): void {
    if (trailIdx < 0 || trailIdx >= sector.compiledTrails.length) return;
    this.mode = 'drone';
    this.controls.enabled = true;
    this.snowcatTrackActive = false;

    const ct = sector.compiledTrails[trailIdx];
    const pSpan = Math.max(0.12, ct.coreEndP - ct.coreStartP);
    const top = sector.samplePointAtProgress(trailIdx, ct.coreStartP + pSpan * 0.14);
    const mid = sector.samplePointAtProgress(trailIdx, ct.coreStartP + pSpan * 0.48);
    const bot = sector.samplePointAtProgress(trailIdx, ct.coreStartP + pSpan * 0.84);
    const midY = sector.getElevation(mid.x, mid.z);

    let dx = bot.x - top.x;
    let dz = bot.z - top.z;
    const len = Math.hypot(dx, dz);
    if (len > 1e-3) {
      dx /= len;
      dz /= len;
    } else {
      dx = 0;
      dz = 1;
    }

    const sideSign = mid.x >= 0 ? -1 : 1;
    const perpX = -dz * sideSign;
    const perpZ = dx * sideSign;

    const camX = clamp(mid.x + dx * 118 + perpX * 44, -192, 192);
    const camZ = clamp(mid.z + dz * 118 + perpZ * 44, -220, 290);
    const camY = ensureClearSightlineY(
      (x, z) => sector.getElevation(x, z),
      camX,
      camZ,
      mid.x,
      midY + 3,
      mid.z,
      midY + 58,
      36,
      14,
    );

    this.tweenCamGoal.set(camX, camY, camZ);
    this.tweenTargetGoal.set(mid.x, midY + 3, mid.z);

    if (immediate) {
      this.tweenActive = false;
      this.camera.position.copy(this.tweenCamGoal);
      this.controls.target.copy(this.tweenTargetGoal);
      this.controls.update();
    } else {
      this.tweenActive = true;
    }
  }

  /** Smoothly fly or scrub the 3D overview camera to any world (x, z) point on the mountain. */
  public flyToWorldPoint(
    sim: SkierSimulation,
    worldX: number,
    worldZ: number,
    distance?: number,
    immediate = false,
  ): void {
    this.mode = 'drone';
    this.controls.enabled = true;
    this.snowcatTrackActive = false;
    const sb = sim.sectorTerrain
      ? sim.sectorTerrain.snowBounds
      : { minX: -170, maxX: 170, minZ: -280, maxZ: 270 };
    const tx = clamp(worldX, sb.minX + 4, sb.maxX - 4);
    const tz = clamp(worldZ, sb.minZ + 4, sb.maxZ - 4);
    const groundY = sim.getElevationAt(tx, tz);

    const curDx = this.camera.position.x - this.controls.target.x;
    const curDz = this.camera.position.z - this.controls.target.z;
    const curHoriz = Math.hypot(curDx, curDz);
    const dist =
      distance !== undefined
        ? clamp(distance, 28, 165)
        : clamp(curHoriz > 12 ? curHoriz : 115, 62, 165);
    const dirX = curHoriz > 8 ? curDx / curHoriz : -0.4;
    const dirZ = curHoriz > 8 ? curDz / curHoriz : 0.916;

    const wb = sim.sectorTerrain
      ? sim.sectorTerrain.worldBounds
      : { minX: -205, maxX: 205, minZ: -315, maxZ: 315 };
    const camX = clamp(tx + dirX * dist, wb.minX + 6, wb.maxX - 6);
    const camZ = clamp(tz + dirZ * dist, wb.minZ + 6, wb.maxZ - 6);
    const camY = ensureClearSightlineY(
      (x, z) => sim.getElevationAt(x, z),
      camX,
      camZ,
      tx,
      groundY + 3,
      tz,
      groundY + dist * 0.52,
      28,
      12,
    );

    this.tweenCamGoal.set(camX, camY, camZ);
    this.tweenTargetGoal.set(tx, groundY + 3, tz);

    if (immediate) {
      this.tweenActive = false;
      this.camera.position.copy(this.tweenCamGoal);
      this.controls.target.copy(this.tweenTargetGoal);
      this.controls.update();
    } else {
      this.tweenActive = true;
    }
  }

  private computeSnowcatGoals(sim: SkierSimulation): void {
    const cat = sim.snowcat;
    const fwdX = Math.sin(cat.yaw);
    const fwdZ = Math.cos(cat.yaw);
    const rightX = Math.cos(cat.yaw);
    const rightZ = -Math.sin(cat.yaw);
    // Offset target slightly downhill/below center so the PistenBully sits comfortably above the bottom forecast dock
    const tx = cat.x + fwdX * 5.0;
    const tz = cat.z + fwdZ * 5.0;
    const groundY = sim.getElevationAt(cat.x, cat.z);
    const wb = sim.sectorTerrain
      ? sim.sectorTerrain.worldBounds
      : { minX: -205, maxX: 205, minZ: -315, maxZ: 315 };
    const camX = clamp(cat.x + fwdX * 22 + rightX * 13, wb.minX + 6, wb.maxX - 6);
    const camZ = clamp(cat.z + fwdZ * 22 + rightZ * 13, wb.minZ + 6, wb.maxZ - 6);
    const camY = ensureClearSightlineY(
      (x, z) => sim.getElevationAt(x, z),
      camX,
      camZ,
      tx,
      groundY + 0.5,
      tz,
      groundY + 11.0,
      16,
      8,
    );
    this.tweenCamGoal.set(camX, camY, camZ);
    this.tweenTargetGoal.set(tx, groundY + 0.5, tz);
  }

  /** Smoothly track the live 3D snowcat from a hero 3/4 front-quarter angle; yields immediately on user orbit/pan. */
  public trackSnowcat(sim: SkierSimulation, immediate = false): void {
    this.mode = 'drone';
    this.controls.enabled = true;
    this.tweenActive = false;
    this.snowcatTrackActive = sim.snowcat.active;
    if (!sim.snowcat.active) return;
    this.computeSnowcatGoals(sim);
    if (immediate) {
      this.camera.position.copy(this.tweenCamGoal);
      this.controls.target.copy(this.tweenTargetGoal);
      this.controls.update();
    }
  }

  /** Jump cleanly to the modeled sector's Summit, Mid Steep/Focus, or Base Plaza zone. */
  public flyToZone(sim: SkierSimulation, zone: 'summit' | 'mid' | 'base'): void {
    const zMatch = sim.conditions.snapshot.zones.find((z) => z.id === zone);
    const sector = sim.sectorTerrain;
    let zx = zMatch?.worldX ?? 0;
    let zz = zMatch?.worldZ ?? 0;
    if (!zMatch) {
      if (zone === 'summit') {
        zx = sim.lift.summitX;
        zz = sim.lift.summitZ;
      } else if (zone === 'base') {
        zx = sim.lift.baseX;
        zz = sim.lift.baseZ;
      } else if (sector) {
        zx = sector.steepPitchFocus.x;
        zz = sector.steepPitchFocus.z;
      }
    }
    this.flyToWorldPoint(sim, zx, zz, zone === 'mid' ? 92 : 112);
  }

  /** Identify where the active camera is looking in world (x, z) and its nearest sector trail. */
  public getLookFocusXZ(sim: SkierSimulation): { x: number; z: number; camX: number; camZ: number; trailIdx: number } {
    const sector = sim.sectorTerrain;
    const camX = this.camera.position.x;
    const camZ = this.camera.position.z;
    if (!sector) {
      return { x: this.controls.target.x, z: this.controls.target.z, camX, camZ, trailIdx: -1 };
    }
    if (this.mode === 'follow' || this.mode === 'ski_pov') {
      const target = this.resolveFollowSkier(sim);
      if (target) {
        const trailIdx =
          target.assignedTrailIdx !== undefined
            ? target.assignedTrailIdx
            : sector.findNearestTrail(target.x, target.z, 65);
        return { x: target.x, z: target.z, camX, camZ, trailIdx };
      }
    }
    if (this.mode === 'lift_pov') {
      const chair = sim.lift.chairs[this.liftPovChairIdx] ?? sim.lift.chairs[0];
      if (chair) {
        return {
          x: chair.x,
          z: chair.z,
          camX,
          camZ,
          trailIdx: sector.findNearestTrail(chair.x, chair.z, 85),
        };
      }
    }
    const tx = this.controls.target.x;
    const tz = this.controls.target.z;
    return {
      x: tx,
      z: tz,
      camX,
      camZ,
      trailIdx: sector.findNearestTrail(tx, tz, 85),
    };
  }

  public cycleFollowSkier(sim: SkierSimulation): SkierAgent | null {
    const clearPiste = sim.agents.filter((a) => {
      if (a.state !== 'skiing' && a.state !== 'hockey_stop') return false;
      const tr = sim.getTrailInfoAt(a.x, a.z);
      return (tr.outsidePisteDist ?? 0) < -5.0 && a.z > -180 && a.z < 205;
    });
    const pool = clearPiste.length > 0 ? clearPiste : sim.agents.filter((a) => a.state === 'skiing');
    if (pool.length === 0) return null;
    const curIdx = pool.findIndex((a) => a.id === sim.selectedSkierId);
    const next = pool[(curIdx + 1) % pool.length];
    sim.selectedSkierId = next.id;
    return next;
  }

  private updateDynamicFov(targetFov: number, dt: number): void {
    const alpha = 1 - Math.exp(-dt * 5.5);
    const nextFov = this.camera.fov + (targetFov - this.camera.fov) * alpha;
    if (Math.abs(nextFov - this.camera.fov) > 0.02) {
      this.camera.fov = nextFov;
      this.camera.updateProjectionMatrix();
    }
  }

  private resolveFollowSkier(sim: SkierSimulation): SkierAgent | null {
    if (sim.isPlayerRiding()) {
      return sim.agents[sim.playerAgentId];
    }
    if (sim.selectedSkierId >= 0 && sim.selectedSkierId < sim.agents.length) {
      const candidate = sim.agents[sim.selectedSkierId];
      if (candidate && candidate.state !== 'queued' && candidate.state !== 'riding_lift') {
        return candidate;
      }
    }
    const fallback =
      sim.agents.find((a) => {
        if (a.state !== 'skiing' || a.z < -160 || a.z > 190) return false;
        return (sim.getTrailInfoAt(a.x, a.z).outsidePisteDist ?? 0) < -6.0;
      }) ??
      sim.agents.find((a) => a.state === 'skiing') ??
      sim.agents[0] ??
      null;
    if (fallback) sim.selectedSkierId = fallback.id;
    return fallback;
  }

  public update(sim: SkierSimulation, dt: number, interpAlpha = 1): void {
    const smooth = 1 - Math.exp(-dt * 5.2);

    if (this.mode === 'whole_resort') {
      this.controls.update();
      return;
    }

    if (this.mode === 'drone' || this.mode === 'crest_cctv') {
      if (this.pressedKeys.size > 0 && !sim.isPlayerRiding()) {
        this.tweenActive = false;
        this.snowcatTrackActive = false;
        let moveFwd = 0;
        let moveRight = 0;
        let zoomDelta = 0;
        if (this.pressedKeys.has('KeyW') || this.pressedKeys.has('ArrowUp')) moveFwd += 1;
        if (this.pressedKeys.has('KeyS') || this.pressedKeys.has('ArrowDown')) moveFwd -= 1;
        if (this.pressedKeys.has('KeyD') || this.pressedKeys.has('ArrowRight')) moveRight += 1;
        if (this.pressedKeys.has('KeyA') || this.pressedKeys.has('ArrowLeft')) moveRight -= 1;
        if (this.pressedKeys.has('KeyQ')) zoomDelta += 1;
        if (this.pressedKeys.has('KeyE')) zoomDelta -= 1;

        const offset = this.camera.position.clone().sub(this.controls.target);
        const camDist = offset.length();
        const panSpd = clamp(camDist * 0.85, 38, 195) * dt;
        const hLen = Math.hypot(offset.x, offset.z) || 1;
        const fwdX = -offset.x / hLen;
        const fwdZ = -offset.z / hLen;
        const rightX = -fwdZ;
        const rightZ = fwdX;

        if (moveFwd !== 0 || moveRight !== 0) {
          const mvLen = Math.hypot(moveFwd, moveRight) || 1;
          const stepX = ((fwdX * moveFwd + rightX * moveRight) / mvLen) * panSpd;
          const stepZ = ((fwdZ * moveFwd + rightZ * moveRight) / mvLen) * panSpd;
          const wb = sim.sectorTerrain
            ? sim.sectorTerrain.worldBounds
            : { minX: -205, maxX: 205, minZ: -315, maxZ: 315 };
          const prevTargetY = sim.getElevationAt(this.controls.target.x, this.controls.target.z);
          this.controls.target.x = clamp(this.controls.target.x + stepX, wb.minX + 12, wb.maxX - 12);
          this.controls.target.z = clamp(this.controls.target.z + stepZ, wb.minZ + 12, wb.maxZ - 12);
          const nextTargetY = sim.getElevationAt(this.controls.target.x, this.controls.target.z);
          const dElev = nextTargetY - prevTargetY;
          this.controls.target.y = Math.max(nextTargetY + 1.5, this.controls.target.y + dElev * 0.95);
          this.camera.position.x = clamp(this.camera.position.x + stepX, wb.minX - 40, wb.maxX + 40);
          this.camera.position.z = clamp(this.camera.position.z + stepZ, wb.minZ - 40, wb.maxZ + 40);
          this.camera.position.y += dElev * 0.95;
        }
        if (zoomDelta !== 0 && camDist > 1) {
          const curOffset = this.camera.position.clone().sub(this.controls.target);
          const nextDist = clamp(camDist * (1 + zoomDelta * dt * 1.15), this.controls.minDistance, this.controls.maxDistance);
          curOffset.setLength(nextDist);
          this.camera.position.copy(this.controls.target).add(curOffset);
        }
      } else if (this.snowcatTrackActive) {
        if (!sim.snowcat.active) {
          this.snowcatTrackActive = false;
        } else {
          this.computeSnowcatGoals(sim);
          const alpha = 1 - Math.exp(-dt * 4.6);
          this.camera.position.lerp(this.tweenCamGoal, alpha);
          this.controls.target.lerp(this.tweenTargetGoal, alpha);
        }
      } else if (this.tweenActive) {
        const reduceMotion = typeof window !== 'undefined' &&
          Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
        if (reduceMotion) {
          this.camera.position.copy(this.tweenCamGoal);
          this.controls.target.copy(this.tweenTargetGoal);
          this.tweenActive = false;
        } else {
          const alpha = 1 - Math.exp(-dt * 6.8);
          this.camera.position.lerp(this.tweenCamGoal, alpha);
          this.controls.target.lerp(this.tweenTargetGoal, alpha);
          if (
            this.camera.position.distanceToSquared(this.tweenCamGoal) < 0.12 &&
            this.controls.target.distanceToSquared(this.tweenTargetGoal) < 0.12
          ) {
            this.tweenActive = false;
          }
        }
      }
      this.controls.update();
      // Keep camera comfortably above snow surface
      const groundY = sim.getElevationAt(this.camera.position.x, this.camera.position.z);
      if (this.camera.position.y < groundY + 4.0) {
        this.camera.position.y = groundY + 4.0;
      }
      this.updateDynamicFov(this.baseFov, dt);
      return;
    }

    if (this.mode === 'lift_pov') {
      this.updateDynamicFov(this.baseFov, dt);
      let chair = sim.lift.chairs[this.liftPovChairIdx];
      if (!chair || !chair.ascending || chair.s > 0.43 || chair.s < 0.06) {
        const nextAsc =
          sim.lift.chairs.find((c) => c.ascending && c.s >= 0.14 && c.s <= 0.34) ??
          sim.lift.chairs.find((c) => c.ascending && c.s >= 0.07 && c.s <= 0.40) ??
          sim.lift.chairs[0];
        this.liftPovChairIdx = nextAsc.index;
        chair = nextAsc;
      }
      const pose = computeLiftPovPose(chair, (x, z) => sim.getElevationAt(x, z));
      this.camera.position.set(pose.camX, pose.camY, pose.camZ);
      this.camera.lookAt(pose.targetX, pose.targetY, pose.targetZ);
      return;
    }

    if (this.mode === 'follow') {
      const target = this.resolveFollowSkier(sim);
      if (!target) return;
      const agentIdx =
        target.id >= 0 && sim.agents[target.id] === target ? target.id : sim.agents.indexOf(target);
      const pose =
        agentIdx >= 0
          ? sim.getInterpolatedAgentPoseInto(agentIdx, interpAlpha, this.poseScratch)
          : target;

      const justFinished = sim.isPlayerLapFinished() && !this.wasPlayerLapFinished;
      this.wasPlayerLapFinished = sim.isPlayerLapFinished();
      this.computeFollowGoals(sim, pose, this.followGoalPos, this.followGoalLook);
      // Snap cleanly on large teleports or lap-finish handoff so the camera never flies through the lift station.
      if (justFinished || this.followPos.distanceToSquared(this.followGoalPos) > 900) {
        this.followPos.copy(this.followGoalPos);
        this.followLook.copy(this.followGoalLook);
      } else {
        this.followPos.x += (this.followGoalPos.x - this.followPos.x) * smooth;
        this.followPos.y += (this.followGoalPos.y - this.followPos.y) * smooth;
        this.followPos.z += (this.followGoalPos.z - this.followPos.z) * smooth;
        const postGroundY = sim.getElevationAt(this.followPos.x, this.followPos.z);
        if (this.followPos.y < postGroundY + 2.2) {
          this.followPos.y = postGroundY + 2.2;
        }
        this.followLook.x += (this.followGoalLook.x - this.followLook.x) * smooth * 1.4;
        this.followLook.y += (this.followGoalLook.y - this.followLook.y) * smooth * 1.4;
        this.followLook.z += (this.followGoalLook.z - this.followLook.z) * smooth * 1.4;
      }

      this.camera.position.copy(this.followPos);
      this.camera.lookAt(this.followLook);
      const speedNorm = sim.isPlayerLapFinished() ? 0 : clamp((target.speed * 3.6 - 24) / 65, 0, 1);
      this.updateDynamicFov(this.baseFov + speedNorm * 7.5, dt);
    } else if (this.mode === 'ski_pov') {
      const target = this.resolveFollowSkier(sim);
      if (!target) return;
      if (sim.isPlayerLapFinished()) {
        // Snap cleanly out to the sunlit base-plaza finish angle instead of passing through the base lift terminal.
        const justFinished = !this.wasPlayerLapFinished;
        this.wasPlayerLapFinished = true;
        this.computeFollowGoals(sim, target, this.followGoalPos, this.followGoalLook);
        if (justFinished) {
          this.followPos.copy(this.followGoalPos);
          this.followLook.copy(this.followGoalLook);
          this.camera.up.copy(this.povWorldUp);
        } else {
          this.followPos.lerp(this.followGoalPos, smooth);
          this.followLook.lerp(this.followGoalLook, smooth * 1.4);
          this.camera.up.lerp(this.povWorldUp, smooth * 1.5).normalize();
        }
        this.camera.position.copy(this.followPos);
        this.camera.lookAt(this.followLook);
        this.updateDynamicFov(this.baseFov, dt);
        return;
      }
      this.wasPlayerLapFinished = false;
      this.computePovGoals(sim, target, interpAlpha);
      const switchedAgent = target.id !== this.lastPovAgentId;
      this.lastPovAgentId = target.id;
      const helmSmooth = switchedAgent ? 1.0 : 1 - Math.exp(-dt * 14.0);
      this.followPos.lerp(this.povTargetPos, helmSmooth);
      this.followLook.lerp(this.povLookGoal, helmSmooth);
      const postGroundY = sim.getElevationAt(this.followPos.x, this.followPos.z);
      if (this.followPos.y < postGroundY + 0.95) {
        this.followPos.y = postGroundY + 0.95;
      }
      this.camera.up.lerp(this.povUpVec, switchedAgent ? 1.0 : 1 - Math.exp(-dt * 10.0)).normalize();
      this.camera.position.copy(this.followPos);
      this.camera.lookAt(this.followLook);
      const speedNorm = clamp((target.speed * 3.6 - 22) / 68, 0, 1);
      this.updateDynamicFov(62.0 + speedNorm * 8.0, dt);
    }
  }
}
