import { LiftPath } from './LiftPath.ts';
import { BULLWHEEL_RADIUS, SECONDARY_TERMINAL_SCALE, TerminalFootprint, queueFrontPosition } from './SlopeContacts.ts';
import {
  LIFT_BASE_X,
  LIFT_BASE_Z,
  LIFT_SUMMIT_X,
  LIFT_SUMMIT_Z,
  getBaseElevation,
  getLiftCordHeightAtT,
} from './BowlTerrain.ts';
import type { LiftTiming } from './liftTiming.ts';
import type { LiftChairState, SkierAgent } from './types.ts';

export const LIFT_CHAIR_COUNT = 28;
const MAX_ESTIMATED_CARRIERS = 120;
const BOARD_PHASE = 0.026;
const UNLOAD_PHASE = 0.47;
const LOOP_TURN_FRAC = 0.025; // s in [-0.025, +0.025] around base, [0.475, 0.525] around summit

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function fallbackLiftLoopSec(worldUnitsPerMeter: number): number {
  return worldUnitsPerMeter < 0.99 ? clamp(64.0 / Math.sqrt(worldUnitsPerMeter), 64.0, 104.0) : 64.0;
}

export function fallbackPassengerRideSec(worldUnitsPerMeter: number): number {
  return fallbackLiftLoopSec(worldUnitsPerMeter) * (UNLOAD_PHASE - BOARD_PHASE);
}

export class ChairliftSystem {
  public readonly chairs: LiftChairState[] = [];
  public liftIndex = 0;
  public liftName = 'Express Chair';
  public tier: 'upper_ridge' | 'lower_sheltered' = 'upper_ridge';
  public onWindHold = false;
  public singlesLineOpen = true;
  public windSpeedScale = 1.0;
  public haulSpeedMultiplier = 1.0;
  public crosswindNorm = 0;
  /** 0 = closed, 1 = fully swung open while a chair is loading in the base terminal */
  public loadingGateOpen = 0;

  /** Queues hold SkierAgent IDs */
  public readonly groupQueue: number[][] = [];
  public readonly singlesQueue: number[] = [];

  public baseX = LIFT_BASE_X;
  public baseZ = LIFT_BASE_Z;
  public summitX = LIFT_SUMMIT_X;
  public summitZ = LIFT_SUMMIT_Z;
  private dirX = 0;
  private dirZ = -1;
  private rightX = 1;
  private rightZ = 0;
  private path!: LiftPath;
  private returnPath?: LiftPath;
  private summitAxis = {dirX: 0, dirZ: -1};
  private worldUnitsPerMeter = 1.0;
  private unloadToward?: { x: number; z: number };
  private terminalScale = 1;
  public baseYaw = 0;
  public terminals: TerminalFootprint[] = [];
  public queueFrontX = 0;
  public queueFrontZ = 0;
  private getElevFn: (x: number, z: number) => number = getBaseElevation;
  private getCordHeightFn: (t: number, returning?: boolean) => number = getLiftCordHeightAtT;

  // Rolling performance metrics for telemetry comparison (Singles ON vs OFF)
  private recentDispatchedLoads: number[] = [];
  private recentWaitSamples: number[] = [];
  private waitSamplesOn: number[] = [];
  private waitSamplesOff: number[] = [];
  private dispatchPhaseAccum = 0;
  public liftOccupancyAvg = 5.4;
  public liftWaitAvgSec = 8.0;

  public get measuredWaitSec(): number | undefined {
    return this.recentWaitSamples.length ? this.liftWaitAvgSec : undefined;
  }
  /** Middle 80% of the most recent simulated boardings on this lift. */
  public get typicalWaitRangeSec(): [number, number] | undefined {
    if (this.recentWaitSamples.length < 10) return undefined;
    const sorted = [...this.recentWaitSamples].sort((a, b) => a - b);
    return [sorted[Math.floor((sorted.length - 1) * 0.1)], sorted[Math.ceil((sorted.length - 1) * 0.9)]];
  }
  public singlesEfficiencyDeltaPct = 0;
  public singlesDeltaMeasured = false;

  private readonly defaultChairCount: number;
  private timing?: LiftTiming;

  public get seatsPerChair(): number {
    return this.timing?.seats ?? 6;
  }

  constructor(chairCount = LIFT_CHAIR_COUNT) {
    this.defaultChairCount = Math.max(4, Math.round(chairCount));
    this.reconfigureLift({
      baseX: LIFT_BASE_X,
      baseZ: LIFT_BASE_Z,
      summitX: LIFT_SUMMIT_X,
      summitZ: LIFT_SUMMIT_Z,
      getElevation: getBaseElevation,
      getCordHeightAtT: getLiftCordHeightAtT,
    });
  }

  public reconfigureLift(cfg: {
    baseX: number;
    baseZ: number;
    summitX: number;
    summitZ: number;
    worldUnitsPerMeter?: number;
    terminalScale?: number;
    path?: LiftPath;
    returnPath?: LiftPath;
    unloadToward?: { x: number; z: number };
    timing?: LiftTiming;
    getElevation: (x: number, z: number) => number;
    getCordHeightAtT: (t: number, returning?: boolean) => number;
  }): void {
    this.baseX = cfg.baseX;
    this.baseZ = cfg.baseZ;
    this.summitX = cfg.summitX;
    this.summitZ = cfg.summitZ;
    this.worldUnitsPerMeter = cfg.worldUnitsPerMeter ?? 1.0;
    this.terminalScale = cfg.terminalScale ?? 1;
    this.unloadToward = cfg.unloadToward;
    this.timing = cfg.timing;
    // Dispatch headway follows rated capacity at full seats and nominal speed.
    const capacity = this.timing?.capacityPerHour;
    const estimatedDispatchSec = this.timing?.estimatedDispatchSec;
    let count = this.defaultChairCount;
    if (capacity) {
      count = Math.round(this.getLoopSec() * capacity / (3600 * this.seatsPerChair));
    } else if (estimatedDispatchSec) {
      // A longer cable needs more carriers to maintain a reasonable dispatch interval.
      count = Math.max(count, Math.min(MAX_ESTIMATED_CARRIERS, Math.ceil(this.getLoopSec() / estimatedDispatchSec)));
    } else if (this.timing) {
      // Lifts with supplied/published ride durations or surface-lift estimates without
      // rated hourly capacity still scale carriers with cable loop length so long lifts
      // maintain realistic alpine headways (~7.5s for quads/triples, ~10s for 6-packs/gondolas).
      const targetHeadwaySec = this.seatsPerChair >= 6 ? 10 : 7.5;
      count = Math.max(count, Math.min(MAX_ESTIMATED_CARRIERS, Math.ceil(this.getLoopSec() / targetHeadwaySec)));
    }
    if (count !== this.chairs.length || this.chairs[0]?.riders.length !== this.seatsPerChair) {
      this.chairs.length = 0;
      for (let index = 0; index < count; index++) {
        this.chairs.push({ index, s: index / count, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0,
          ascending: index / count < 0.5, riders: Array(this.seatsPerChair).fill(-1) });
      }
    }
    this.getElevFn = cfg.getElevation;
    this.getCordHeightFn = cfg.getCordHeightAtT;

    this.path = cfg.path ?? new LiftPath({x:this.baseX, z:this.baseZ}, {x:this.summitX, z:this.summitZ});
    this.returnPath = cfg.returnPath;
    const baseAxis = this.path.at(0);
    this.summitAxis = this.path.at(1);
    this.dirX = baseAxis.dirX;
    this.dirZ = baseAxis.dirZ;
    this.rightX = -this.dirZ;
    this.rightZ = this.dirX;
    this.baseYaw = Math.atan2(this.dirX, this.dirZ);

    const scale = this.terminalScale * (this.liftIndex === 0 ? 1 : SECONDARY_TERMINAL_SCALE);
    this.terminals = [
      new TerminalFootprint(this.baseX, this.baseZ, cfg.getElevation(this.baseX, this.baseZ), this.baseYaw, scale, this.terminalScale),
      new TerminalFootprint(this.summitX, this.summitZ, cfg.getElevation(this.summitX, this.summitZ), Math.atan2(this.summitAxis.dirX,this.summitAxis.dirZ) + Math.PI, scale, this.terminalScale),
    ];
    const queueFront = queueFrontPosition(this.baseX, this.baseZ, this.baseX + this.dirX, this.baseZ + this.dirZ, this.terminalScale, this.liftIndex);
    this.queueFrontX = queueFront.x;
    this.queueFrontZ = queueFront.z;
    this.clearAllRidersAndQueues();
    this.onWindHold = false;
    for (const chair of this.chairs) {
      this.updateChairPose(chair);
    }
  }

  public getLiftAxes(): { dirX: number; dirZ: number; rightX: number; rightZ: number } {
    return { dirX: this.dirX, dirZ: this.dirZ, rightX: this.rightX, rightZ: this.rightZ };
  }

  public setSinglesLineOpen(open: boolean): void {
    if (this.singlesLineOpen === open) return;
    this.singlesLineOpen = open;
    if (!open && this.singlesQueue.length > 0) {
      // Fold queued singles back into standard corral as size-1 units
      while (this.singlesQueue.length > 0) {
        const sid = this.singlesQueue.shift()!;
        this.groupQueue.push([sid]);
      }
    }
  }

  public getLoopSec(): number {
    if (this.timing) return this.timing.nominalRideSec / (UNLOAD_PHASE - BOARD_PHASE);
    return fallbackLiftLoopSec(this.worldUnitsPerMeter);
  }

  public getPassengerRideSec(): number {
    return this.getLoopSec() * (UNLOAD_PHASE - BOARD_PHASE) / (this.windSpeedScale * this.haulSpeedMultiplier);
  }

  public getChairIntervalSec(): number {
    return (
      this.getLoopSec() /
      (Math.max(4, this.chairs.length) * Math.max(0.08, this.windSpeedScale * this.haulSpeedMultiplier))
    );
  }

  public clearAllRidersAndQueues(): void {
    this.groupQueue.length = 0;
    this.singlesQueue.length = 0;
    this.recentDispatchedLoads.length = 0;
    this.recentWaitSamples.length = 0;
    this.waitSamplesOn.length = 0;
    this.waitSamplesOff.length = 0;
    this.dispatchPhaseAccum = 0;
    this.liftWaitAvgSec = 4.0;
    this.liftOccupancyAvg = this.seatsPerChair * (this.singlesLineOpen ? 5.6 / 6 : 4.1 / 6);
    for (const c of this.chairs) {
      c.riders.fill(-1);
    }
  }

  public captureTraffic() {
    return {
      chairs: this.chairs.map(chair => ({ ...chair, riders: [...chair.riders] })),
      groups: this.groupQueue.map(group => [...group]),
      singles: [...this.singlesQueue],
      singlesOpen: this.singlesLineOpen,
      hold: this.onWindHold,
      gate: this.loadingGateOpen,
      phase: this.dispatchPhaseAccum,
      loads: [...this.recentDispatchedLoads],
      waits: [...this.recentWaitSamples],
      waitsOn: [...this.waitSamplesOn],
      waitsOff: [...this.waitSamplesOff],
      occupancy: this.liftOccupancyAvg,
      wait: this.liftWaitAvgSec,
      efficiency: this.singlesEfficiencyDeltaPct,
    };
  }

  public restoreTraffic(state: ReturnType<ChairliftSystem['captureTraffic']>): void {
    const singlesOpen = this.singlesLineOpen;
    for (const chair of state.chairs) {
      Object.assign(this.chairs[chair.index], chair, { riders: [...chair.riders] });
    }
    this.groupQueue.splice(0, this.groupQueue.length, ...state.groups.map(group => [...group]));
    this.singlesQueue.splice(0, this.singlesQueue.length, ...state.singles);
    this.singlesLineOpen = state.singlesOpen;
    this.setSinglesLineOpen(singlesOpen);
    this.onWindHold = state.hold;
    this.loadingGateOpen = state.gate;
    this.dispatchPhaseAccum = state.phase;
    this.recentDispatchedLoads = [...state.loads];
    this.recentWaitSamples = [...state.waits];
    this.waitSamplesOn = [...state.waitsOn];
    this.waitSamplesOff = [...state.waitsOff];
    this.liftOccupancyAvg = state.occupancy;
    this.liftWaitAvgSec = state.wait;
    this.singlesEfficiencyDeltaPct = state.efficiency;
  }

  public removeAgentFromLift(agentId: number): void {
    for (let i = this.singlesQueue.length - 1; i >= 0; i--) {
      if (this.singlesQueue[i] === agentId) this.singlesQueue.splice(i, 1);
    }
    for (let i = this.groupQueue.length - 1; i >= 0; i--) {
      const pkt = this.groupQueue[i];
      const idx = pkt.indexOf(agentId);
      if (idx >= 0) {
        pkt.splice(idx, 1);
        if (pkt.length === 0) this.groupQueue.splice(i, 1);
      }
    }
    for (let i = 0; i < this.chairs.length; i++) {
      const r = this.chairs[i].riders;
      for (let s = 0; s < r.length; s++) {
        if (r[s] === agentId) r[s] = -1;
      }
    }
  }

  public setWindHold(hold: boolean, allAgents?: SkierAgent[]): void {
    this.onWindHold = hold;
    if (!hold || !allAgents) return;
    // Release queued base skiers back onto snow so they redirect to open sheltered pod lifts
    const releaseId = (aid: number): void => {
      const a = allAgents[aid];
      if (!a || a.state !== 'queued') return;
      a.state = 'skiing';
      a.assignedLiftIdx = undefined;
      a.inBaseApproach = false;
      a.speed = 3.4;
      a.yaw = this.baseYaw + Math.PI;
    };
    while (this.groupQueue.length > 0) {
      const pkt = this.groupQueue.shift()!;
      for (let i = 0; i < pkt.length; i++) releaseId(pkt[i]);
    }
    while (this.singlesQueue.length > 0) {
      releaseId(this.singlesQueue.shift()!);
    }
    this.recomputeLiftMetrics();
  }

  public enqueueAgent(agent: SkierAgent, allAgents: SkierAgent[], simTime: number): void {
    agent.state = 'queued';
    agent.assignedLiftIdx = this.liftIndex;
    agent.speed = 0;
    agent.vx = 0;
    agent.vy = 0;
    agent.vz = 0;
    agent.airborne = false;
    agent.queueEnterTime = simTime;

    // Check if agent belongs to a multi-person group (group_member or ski school snake)
    if (agent.groupId > 0) {
      // Try joining an existing corral packet for this same groupId (only if waiting in groupQueue)
      let existing: number[] | undefined;
      for (let i = 0; i < this.groupQueue.length; i++) {
        const pkt = this.groupQueue[i];
        const first = allAgents[pkt[0]];
        if (first && first.groupId === agent.groupId && pkt.length < this.seatsPerChair) {
          existing = pkt;
          break;
        }
      }
      if (existing) {
        existing.push(agent.id);
        this.positionQueueRow(existing, this.groupQueue.indexOf(existing), allAgents, 1);
        return;
      }

      // If agent is solo in simulation (no other active partner with same groupId), treat as solo!
      let hasPeer = false;
      for (let i = 0; i < allAgents.length; i++) {
        const other = allAgents[i];
        if (other.groupId === agent.groupId && other.id !== agent.id) {
          hasPeer = true;
          break;
        }
      }
      if (hasPeer) {
        this.groupQueue.push([agent.id]);
        this.positionQueueSlot(agent, -1.6, (this.groupQueue.length - 1) * 1.45, 1);
        return;
      }
    }

    if (this.singlesLineOpen) {
      this.singlesQueue.push(agent.id);
      this.positionQueueSlot(agent, 2.85, (this.singlesQueue.length - 1) * 1.25, 1);
    } else {
      this.groupQueue.push([agent.id]);
      this.positionQueueSlot(agent, -1.6, (this.groupQueue.length - 1) * 1.45, 1);
    }
  }

  public getQueueCounts(): { groupsPeople: number; singlesPeople: number; total: number } {
    let g = 0;
    for (const pkt of this.groupQueue) g += pkt.length;
    const s = this.singlesQueue.length;
    return { groupsPeople: g, singlesPeople: s, total: g + s };
  }

  private updateChairPose(chair: LiftChairState): void {
    const s = ((chair.s % 1) + 1) % 1;
    chair.s = s;

    if (s <= LOOP_TURN_FRAC || s >= 1 - LOOP_TURN_FRAC) {
      // Base terminal horizontal bullwheel turn centered at (baseX, baseZ)
      const phase = s <= LOOP_TURN_FRAC ? s + LOOP_TURN_FRAC : s - (1 - LOOP_TURN_FRAC);
      const frac = phase / (2 * LOOP_TURN_FRAC); // 0 (-right) -> 1 (+right) sweeping behind base (+dir reversed)
      const angle = Math.PI - frac * Math.PI; // Pi -> 0 around -dir semicircle
      const radialRight = Math.cos(angle) * BULLWHEEL_RADIUS;
      const radialBack = -Math.sin(angle) * BULLWHEEL_RADIUS;
      chair.x = this.baseX + this.rightX * radialRight + this.dirX * radialBack;
      chair.z = this.baseZ + this.rightZ * radialRight + this.dirZ * radialBack;
      chair.y = this.getCordHeightFn(0);
      chair.yaw = this.baseYaw + Math.PI * (1 - frac);
      chair.pitch = 0;
      chair.ascending = frac > 0.5;
    } else if (s >= 0.5 - LOOP_TURN_FRAC && s <= 0.5 + LOOP_TURN_FRAC) {
      // Summit terminal bullwheel turn
      const frac = (s - (0.5 - LOOP_TURN_FRAC)) / (2 * LOOP_TURN_FRAC); // 0 (+right) -> 1 (-right)
      const angle = frac * Math.PI;
      const radialRight = Math.cos(angle) * BULLWHEEL_RADIUS;
      const radialFwd = Math.sin(angle) * BULLWHEEL_RADIUS;
      const {dirX, dirZ} = this.summitAxis;
      chair.x = this.summitX - dirZ * radialRight + dirX * radialFwd;
      chair.z = this.summitZ + dirX * radialRight + dirZ * radialFwd;
      chair.y = this.getCordHeightFn(1);
      chair.yaw = Math.atan2(dirX, dirZ) - Math.PI * frac;
      chair.pitch = 0;
      chair.ascending = frac < 0.5;
    } else {
      const ascending = s < 0.5;
      const t = ascending ? (s - LOOP_TURN_FRAC) / (0.5 - 2 * LOOP_TURN_FRAC)
        : 1 - (s - 0.5 - LOOP_TURN_FRAC) / (0.5 - 2 * LOOP_TURN_FRAC);
      const p = (!ascending && this.returnPath ? this.returnPath : this.path).at(t);
      const side = ascending ? BULLWHEEL_RADIUS : -BULLWHEEL_RADIUS;
      chair.x = p.x - p.dirZ * side;
      chair.z = p.z + p.dirX * side;
      chair.y = this.getCordHeightFn(t, !ascending);
      chair.yaw = Math.atan2(p.dirX, p.dirZ) + (ascending ? 0 : Math.PI);
      chair.pitch = ascending ? Math.atan2(this.getCordHeightFn(clamp(t + 0.01, 0, 1)) - chair.y, 0.01 * this.path.length) : 0;
      chair.ascending = ascending;
    }
  }

  public step(dt: number, agents: SkierAgent[], simTime: number): void {
    const loopSec = this.getLoopSec();
    let hasSeatedRiders = false;
    if (this.onWindHold) {
      for (let i = 0; i < this.chairs.length && !hasSeatedRiders; i++) {
        const riders = this.chairs[i].riders;
        for (let slot = 0; slot < riders.length; slot++) {
          if (riders[slot] >= 0) {
            hasSeatedRiders = true;
            break;
          }
        }
      }
    }
    const holdMult = this.onWindHold ? (hasSeatedRiders ? 0.55 : 0) : 1;
    const ds = (dt / loopSec) * this.windSpeedScale * this.haulSpeedMultiplier * holdMult;

    let targetGateOpen = 0;
    for (let i = 0; i < this.chairs.length; i++) {
      const chair = this.chairs[i];
      const prevS = chair.s;
      const nextS = prevS + ds;
      chair.s = nextS % 1;
      this.updateChairPose(chair);
      const sNow = chair.s;
      const onCableSpan =
        (sNow > LOOP_TURN_FRAC && sNow < 0.5 - LOOP_TURN_FRAC) ||
        (sNow > 0.5 + LOOP_TURN_FRAC && sNow < 1 - LOOP_TURN_FRAC);
      if (onCableSpan && this.crosswindNorm > 0.01) {
        const spanT =
          sNow < 0.5
            ? (sNow - LOOP_TURN_FRAC) / (0.5 - 2 * LOOP_TURN_FRAC)
            : 1 - (sNow - (0.5 + LOOP_TURN_FRAC)) / (0.5 - 2 * LOOP_TURN_FRAC);
        const spanExposure = 0.42 + 0.58 * clamp(spanT, 0, 1);
        let seatedCount = 0;
        for (let r = 0; r < chair.riders.length; r++) {
          if (chair.riders[r] >= 0) seatedCount++;
        }
        const massDamp = 1.08 - (seatedCount / this.seatsPerChair) * 0.24;
        const steadyLean = 0.052 * this.crosswindNorm * spanExposure * massDamp;
        const swing =
          (Math.sin(simTime * 1.92 + chair.index * 1.37) * 0.115 +
            Math.sin(simTime * 3.18 + chair.index * 2.41) * 0.042) *
          this.crosswindNorm *
          spanExposure *
          massDamp;
        chair.roll = clamp(steadyLean + swing, -0.28, 0.28);
      } else {
        chair.roll = 0;
      }

      // Base RFID loading wicket gate timing: swings open smoothly as chair enters loading zone (s in [0.008, 0.036])
      if (!this.onWindHold && ds > 0 && sNow >= 0.008 && sNow <= 0.036) {
        const openBell = Math.sin(((sNow - 0.008) / 0.028) * Math.PI);
        if (openBell > targetGateOpen) targetGateOpen = openBell;
      }

      // 1. Check Unload Crossing at Summit Bullwheel Entry (s crosses 0.470)
      if (ds > 0 && prevS < UNLOAD_PHASE && chair.s >= UNLOAD_PHASE) {
        this.unloadChair(chair, agents);
      }

      // 2. Check Loading Crossing at Base Terminal Exit (blocked during wind hold)
      if (!this.onWindHold && ds > 0 && ((prevS < BOARD_PHASE && nextS >= BOARD_PHASE) || nextS >= 1 + BOARD_PHASE)) {
        this.boardChair(chair, agents, simTime);
      }

      // 3. Position seated riders along chair bench & recover quad fatigue uphill
      this.positionChairRiders(chair, agents, dt);
    }

    const gateAlpha = clamp(dt * 9.5, 0, 1);
    this.loadingGateOpen += (targetGateOpen - this.loadingGateOpen) * gateAlpha;
    if (this.loadingGateOpen < 0.005) this.loadingGateOpen = 0;

    // Reposition queued skiers neatly inside the Base Corral mazes (so you see real queues forming!)
    this.positionQueuedSkiers(agents, dt);

    this.dispatchPhaseAccum += dt;
    if (this.dispatchPhaseAccum > 1.0) {
      this.dispatchPhaseAccum = 0;
      this.recomputeLiftMetrics();
    }
  }

  private boardChair(chair: LiftChairState, agents: SkierAgent[], simTime: number): void {
    chair.riders.fill(-1);
    let seatsUsed = 0;

    // Step A: Board next primary packet from groupQueue (if any)
    if (this.groupQueue.length > 0) {
      const firstGroup = this.groupQueue.shift()!;
      for (let i = 0; i < firstGroup.length && seatsUsed < chair.riders.length; i++) {
        chair.riders[seatsUsed++] = firstGroup[i];
      }

      // Group-splitting reluctance: a 2-person buddy pair may squeeze onto remaining seats if it fits whole,
      // whereas 3+ groups refuse to break up for a partially empty chair!
      if (seatsUsed < chair.riders.length && this.groupQueue.length > 0) {
        const rem = chair.riders.length - seatsUsed;
        const nextGroup = this.groupQueue[0];
        const willingToPair = nextGroup.length === 1 || (nextGroup.length === 2 && nextGroup.length <= rem);
        if (willingToPair) {
          this.groupQueue.shift();
          for (let i = 0; i < nextGroup.length && seatsUsed < chair.riders.length; i++) {
            chair.riders[seatsUsed++] = nextGroup[i];
          }
        }
      }
    }

    // Step B: Singles Line efficiency! Fill any leftover seats from singlesQueue if open
    if (this.singlesLineOpen) {
      while (seatsUsed < chair.riders.length && this.singlesQueue.length > 0) {
        chair.riders[seatsUsed++] = this.singlesQueue.shift()!;
      }
    }

    // Update rider agent states and record corral wait time
    for (let slot = 0; slot < chair.riders.length; slot++) {
      const aid = chair.riders[slot];
      if (aid < 0 || aid >= agents.length) continue;
      const agent = agents[aid];
      agent.state = 'riding_lift';
      agent.assignedChairIdx = chair.index;
      agent.seatSlot = slot;
      const waitSec = Math.max(0, simTime - agent.queueEnterTime);
      this.recentWaitSamples.push(waitSec);
      if (this.recentWaitSamples.length > 80) this.recentWaitSamples.shift();
      const bucket = this.singlesLineOpen ? this.waitSamplesOn : this.waitSamplesOff;
      bucket.push(waitSec);
      if (bucket.length > 60) bucket.shift();
    }

    if (seatsUsed > 0 || this.groupQueue.length > 0 || this.singlesQueue.length > 0) {
      this.recentDispatchedLoads.push(seatsUsed);
      if (this.recentDispatchedLoads.length > 36) this.recentDispatchedLoads.shift();
    }
  }

  private unloadChair(chair: LiftChairState, agents: SkierAgent[]): void {
    const uScale = this.terminalScale < 1 ? this.terminalScale : Math.max(0.55, this.worldUnitsPerMeter);
    const dx = this.unloadToward ? this.unloadToward.x - this.summitX : -this.summitAxis.dirX;
    const dz = this.unloadToward ? this.unloadToward.z - this.summitZ : -this.summitAxis.dirZ;
    const magnitude = Math.hypot(dx, dz) || 1;
    const downX = dx / magnitude;
    const downZ = dz / magnitude;
    const downYaw = Math.atan2(downX, downZ);
    const rightX = -this.summitAxis.dirZ, rightZ = this.summitAxis.dirX;
    const inwardDot = -this.summitX * rightX + -this.summitZ * rightZ;
    const inwardSign = inwardDot >= 0 ? 1 : -1;
    const rampLength = this.terminalScale < 1 ? 10.5 * uScale : Math.max(7.2, 10.5 * uScale);
    const lateralExit = this.unloadToward ? 0 : inwardSign * 8.0 * uScale;
    const unloadBaseX = this.summitX + rightX * lateralExit + downX * rampLength;
    const unloadBaseZ = this.summitZ + rightZ * lateralExit + downZ * rampLength;

    for (let slot = 0; slot < chair.riders.length; slot++) {
      const aid = chair.riders[slot];
      if (aid < 0 || aid >= agents.length) continue;
      const agent = agents[aid];
      chair.riders[slot] = -1;
      agent.assignedChairIdx = -1;
      agent.state = 'unloading';
      agent.stateTimer = 1.6;
      const lat = (slot - (chair.riders.length - 1) / 2) * 1.35 * uScale;
      const fwdOff = (slot % 2) * 1.5 * uScale;
      agent.x = unloadBaseX + rightX * lat + downX * fwdOff;
      agent.z = unloadBaseZ + rightZ * lat + downZ * fwdOff;
      agent.y = this.getElevFn(agent.x, agent.z);
      agent.yaw = downYaw + (agent.trailChoice === 'west' ? -0.32 : 0.32);
      agent.speed = 4.6;
      agent.vx = Math.sin(agent.yaw) * agent.speed;
      agent.vz = Math.cos(agent.yaw) * agent.speed;
      agent.carveLean = 0;
      agent.runsCompleted = (agent.runsCompleted ?? 0) + 1;
      agent.lastCrestPauseRun = -1;
      // Reset path trail history for snake leaders so kids follow smoothly from summit
      agent.pathHistory.fill(0);
      for (let k = 0; k < agent.pathHistory.length; k += 2) {
        agent.pathHistory[k] = agent.x;
        agent.pathHistory[k + 1] = agent.z;
      }
    }
  }

  private positionChairRiders(chair: LiftChairState, agents: SkierAgent[], dt: number): void {
    const seatLocalRight = Math.cos(chair.yaw);
    const seatLocalFwdZ = Math.cos(chair.yaw);
    const seatLocalFwdX = Math.sin(chair.yaw);
    const seatRightX = -seatLocalFwdZ;
    const seatRightZ = seatLocalRight === 0 ? 0 : seatLocalFwdX;
    // Exact chair local right vector perpendicular to chair forward (+sin(yaw), +cos(yaw))
    const rx = Math.cos(chair.yaw);
    const rz = -Math.sin(chair.yaw);
    void seatRightX;
    void seatRightZ;

    const roll = chair.roll ?? 0;
    const cosR = Math.cos(roll);
    const sinR = Math.sin(roll);
    for (let slot = 0; slot < chair.riders.length; slot++) {
      const aid = chair.riders[slot];
      if (aid < 0 || aid >= agents.length) continue;
      const agent = agents[aid];
      const lateral = (slot - (chair.riders.length - 1) / 2) * 0.52;
      const swayLat = lateral * cosR + 2.32 * sinR;
      const swayY = -2.32 * cosR + lateral * sinR;
      agent.x = chair.x + rx * swayLat * this.terminalScale;
      agent.z = chair.z + rz * swayLat * this.terminalScale;
      agent.y = chair.y + swayY * this.terminalScale;
      agent.yaw = chair.yaw;
      agent.carveLean = roll;
      agent.wedgeAngle = 0;
      agent.speed = 0;
      agent.fatigue = Math.max(0, agent.fatigue - dt * 0.024);
    }
  }

  private positionQueueSlot(
    agent: SkierAgent,
    lane: number,
    back: number,
    alpha: number,
    yawOffset = 0,
  ): void {
    const x = this.queueFrontX + (this.rightX * lane - this.dirX * back) * this.terminalScale;
    const z = this.queueFrontZ + (this.rightZ * lane - this.dirZ * back) * this.terminalScale;
    agent.x += (x - agent.x) * alpha;
    agent.z += (z - agent.z) * alpha;
    agent.y = this.getElevFn(agent.x, agent.z);
    agent.yaw = this.baseYaw + yawOffset;
    agent.carveLean = 0;
    agent.wedgeAngle = 0;
  }

  private positionQueueRow(packet: number[], row: number, agents: SkierAgent[], alpha: number): void {
    // Fold long lift lines into serpentine ski-corral switchback lanes so queues stay compact inside the base plaza.
    const maxRowsPerLane = 14;
    const laneIdx = Math.floor(row / maxRowsPerLane);
    const inLane = row % maxRowsPerLane;
    const reverse = laneIdx % 2 === 1;
    const depthRow = reverse ? maxRowsPerLane - 1 - inLane : inLane;
    const laneShift = -laneIdx * 5.2;
    const yawOffset = reverse ? Math.PI : 0;
    for (let c = 0; c < packet.length; c++) {
      const agent = agents[packet[c]];
      if (agent) {
        this.positionQueueSlot(agent, c - (packet.length - 1) * 0.5 - 1.6 + laneShift, depthRow * 1.45, alpha, yawOffset);
      }
    }
  }

  private positionQueuedSkiers(agents: SkierAgent[], dt: number): void {
    const alpha = clamp(dt * 7.5, 0, 1);
    for (let row = 0; row < this.groupQueue.length; row++) {
      const packet = this.groupQueue[row];
      this.positionQueueRow(packet, row, agents, alpha);
      for (const id of packet) {
        const agent = agents[id];
        if (agent) agent.fatigue = Math.max(0, agent.fatigue - dt * 0.014);
      }
    }
    const maxSinglesPerLane = 16;
    for (let row = 0; row < this.singlesQueue.length; row++) {
      const agent = agents[this.singlesQueue[row]];
      if (!agent) continue;
      const laneIdx = Math.floor(row / maxSinglesPerLane);
      const inLane = row % maxSinglesPerLane;
      const reverse = laneIdx % 2 === 1;
      const depthRow = reverse ? maxSinglesPerLane - 1 - inLane : inLane;
      const lane = 2.85 + laneIdx * 1.55;
      this.positionQueueSlot(agent, lane, depthRow * 1.25, alpha, reverse ? Math.PI : 0);
      agent.fatigue = Math.max(0, agent.fatigue - dt * 0.014);
    }
  }

  public recomputeLiftMetrics(): void {
    if (this.recentDispatchedLoads.length > 0) {
      let sum = 0;
      for (const l of this.recentDispatchedLoads) sum += l;
      this.liftOccupancyAvg = sum / this.recentDispatchedLoads.length;
    } else {
      this.liftOccupancyAvg = this.seatsPerChair * (this.singlesLineOpen ? 5.6 / 6 : 4.1 / 6);
    }

    const totalQueued = this.getQueueCounts().total;
    const chairIntervalSec = this.getChairIntervalSec();
    const effOcc = Math.max(1.5, this.liftOccupancyAvg);
    const throughputPerSec = effOcc / Math.max(0.25, chairIntervalSec);
    const queueClearanceSec = 0.5 * chairIntervalSec + totalQueued / throughputPerSec;

    if (this.recentWaitSamples.length > 0) {
      let sumW = 0;
      for (const w of this.recentWaitSamples) sumW += w;
      const sampleAvg = sumW / this.recentWaitSamples.length;
      const w = clamp(this.recentWaitSamples.length / 24, 0.25, 0.7);
      this.liftWaitAvgSec = w * sampleAvg + (1 - w) * queueClearanceSec;
    } else {
      this.liftWaitAvgSec = queueClearanceSec;
    }

    if (this.waitSamplesOn.length >= 3 && this.waitSamplesOff.length >= 3) {
      const avgOn = this.waitSamplesOn.reduce((a, b) => a + b, 0) / this.waitSamplesOn.length;
      const avgOff = this.waitSamplesOff.reduce((a, b) => a + b, 0) / this.waitSamplesOff.length;
      if (avgOff > 0.1) {
        this.singlesEfficiencyDeltaPct = ((avgOff - avgOn) / avgOff) * 100;
        this.singlesDeltaMeasured = true;
      }
    } else {
      this.singlesEfficiencyDeltaPct = 0;
      this.singlesDeltaMeasured = false;
    }
  }
}
