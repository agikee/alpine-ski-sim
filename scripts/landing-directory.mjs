import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function landingDirectory() {
  const module = 'virtual:resort-directory';
  let root, mode;
  return {
    name: 'resort-directory',
    configResolved(config) { root = config.root; mode = config.mode; },
    resolveId(id) { if (id === module) return '\0' + module; },
    load(id) {
      if (id !== '\0' + module) return;
      const read = file => {
        const path = resolve(root, file);
        this.addWatchFile(path);
        return JSON.parse(readFileSync(path, 'utf8'));
      };
      const records = read('src/sim/resorts/generated/imported-resorts.json');
      const { areas, links, groups, unmapped } = read('config/mapped-resorts.json');
      const rows = Object.values(records).filter(r => r.catalog && (mode !== 'sites-demo' || r.profile)).map(({catalog, profile, region}) => {
        const { id, name, country, place, subdivision, localName, aliases } = catalog;
        const gap = unmapped[id];
        const guide = gap?.terrainGuide;
        const kind = groups[id] ? 'group' : profile || areas[id] || links[id] ? 'mountain' : 'weather';
        return { id, name, country, place, subdivision, localName, aliases, region:region?.name, kind,
          members:groups[id], featured:groups[id] && (profile || areas[id]) ? true : undefined, gap:gap && {reason:gap.reason, url:gap.url, terrain:guide && {name:guide.name, plan:guide.plan, topo:guide.topo}} };
      }).sort((a,b) => a.name.localeCompare(b.name,'en'));
      return 'export default ' + JSON.stringify(rows);
    },
  };
}
