import { readFileSync } from 'node:fs';
import { makeCourse } from './gates.mjs';

export const network = JSON.parse(readFileSync(new URL('../../public/resort-networks/heavenly-tahoe.json', import.meta.url)));
const feature = id => {
  const found = network.features.find(f => f.id === id);
  if (!found) throw new Error('Heavenly course geometry changed: ' + id);
  return found.paths[0];
};
export const liftPath = feature('8d59cd93d18e4a5e0fb63ef6c5458bedd5a5ac31');
export const sections = [
  { name: 'High Five', path: feature('e0762c9469896bf816343930a16a7c5379ddb236'), from: 0.20, to: 0.50 },
  { name: 'Lower Ridge Run', path: feature('025b922fd46926dee1f06f66ce2b1c08cfe36ae5'), from: 0.10, to: 0.90 },
  { name: 'Double Down', path: feature('0b762961166c534246265b0e24819e8447100206'), from: 0.10, to: 0.90 },
];
export const courses = [makeCourse(liftPath, 22), ...sections.map(s => makeCourse(s.path, 35, s.from, s.to))];

export function median(values) {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function summarize(values) {
  const value = median(values);
  return { count: values.length, medianSec: value === null ? null : Math.round(value),
    rangeSec: values.length ? [Math.round(Math.min(...values)), Math.round(Math.max(...values))] : null };
}
