import imported from './generated/imported-resorts.json' with { type: 'json' };

export default Object.values(imported).flatMap(resort => resort.catalog ? [resort.catalog] : [])
  .sort((a, b) => a.name.localeCompare(b.name, 'en'));
