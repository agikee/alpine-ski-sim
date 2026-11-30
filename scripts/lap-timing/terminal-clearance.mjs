// Sweep a rider along the exposed front and rear of each terminal at a known physical clearance.
import {readFile} from 'node:fs/promises';
import {buildNetworkTransfer} from '../../src/sim/resorts/networkSector.ts';
import {NetworkTerrain} from '../../src/sim/resorts/resortNetwork.ts';
import {ResortSectorTerrain} from '../../src/sim/ResortSectorTerrain.ts';
import { STATION_DECK, BODY_RADIUS, SECONDARY_TERMINAL_SCALE } from '../../src/sim/SlopeContacts.ts';
import { SkierSimulation } from '../../src/sim/SkierSimulation.ts';
import { loadResortSectorTerrain } from '../../src/sim/ResortSectorTerrain.ts';
import { SIMULATOR_REGISTRY } from '../../src/sim/resorts/resortRegistry.ts';

const results=[];
for (const id of process.argv.slice(2)) {
  const read = async name => JSON.parse(await readFile(new URL('../../public/resort-networks/'+name+'.json',import.meta.url)));
  const network = await read(id);
  const sectors = [await loadResortSectorTerrain(id)];
  if (network.transfers?.length) {
    const g = await read('terrain/'+id);
    const terrain = new NetworkTerrain(g.cols, g.rows, g.step, g.margin, g.elevations);
    for (const transfer of network.transfers) sectors.push(new ResortSectorTerrain(buildNetworkTransfer(network,terrain,transfer)));
  }
  for (const sector of sectors) {
  const sim = new SkierSimulation();
  sim.setSkierCount(1);
  sim.setResortWithSector(SIMULATOR_REGISTRY[id], sector);
  const bodyScale = sector.spec.mappedTransfer ? sector.spec.worldUnitsPerMeter : 1;
  let openLaneBlocked=0, platformMissed=0, probes=0;
  for (const lift of sim.getAllLifts()) {
    const scale = bodyScale * (lift.liftIndex === 0 ? 1 : SECONDARY_TERMINAL_SCALE);
    for (const [i, terminal] of lift.terminals.entries()) {
      const yaw = lift.baseYaw + i*Math.PI;
      const x = i ? lift.summitX : lift.baseX;
      const z = i ? lift.summitZ : lift.baseZ;
      for (const across of [-2, 0, 2]) for (const end of [-1,1]) {
        function hit(margin) {
          const along = end * (STATION_DECK.depth / 2 * scale + margin * bodyScale);
          return terminal.contains({x:x+Math.cos(yaw)*across*scale+Math.sin(yaw)*along,
            z:z-Math.sin(yaw)*across*scale+Math.cos(yaw)*along});
        }
        openLaneBlocked += Number(hit(BODY_RADIUS + 0.15));
        platformMissed += Number(!hit(BODY_RADIUS - 0.15));
        probes++;
      }
    }
  }
  results.push({id,sector:sector.spec.podName,bodyScale,probesPerSide:probes,openLaneBlocked,platformMissed});
  }
}
console.log(JSON.stringify(results,null,2));
