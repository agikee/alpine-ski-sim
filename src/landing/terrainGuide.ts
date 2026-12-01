interface Relief {
  resortId: string;
  rows: number;
  cols: number;
  step: number;
  outline: [number, number][];
  elevations: number[];
}

// Orthographic relief in metre coordinates, with no vertical exaggeration.
// The boundary comes from the zoning layer and is independent of the DEM.
export async function showTerrainGuide(container: HTMLElement, id: string, name: string) {
  const response = await fetch('/terrain-guides/' + encodeURIComponent(id) + '.json');
  if (!response.ok) throw new Error('Terrain unavailable');
  const data: Relief = await response.json();
  const { cols, rows, step, elevations, outline } = data;
  if (data.resortId !== id || cols < 2 || rows < 2 || step <= 0 ||
      elevations.length !== rows * cols || !elevations.every(Number.isFinite) || outline.length < 4)
    throw new Error('Incomplete terrain');

  const canvas = document.createElement('canvas');
  canvas.width = 900;
  canvas.height = 465;
  canvas.setAttribute('role', 'img');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Relief unavailable');
  const ctx = context;
  const width = (cols-1)*step, depth = (rows-1)*step;
  const low = Math.min(...elevations), high = Math.max(...elevations);
  const controls = document.createElement('label');
  controls.textContent = 'View from ';
  const direction = document.createElement('select');
  for (const [value, label] of ['North','East','South','West'].entries()) direction.add(new Option(label, String(value)));
  controls.append(direction);
  const caption = document.createElement('p');
  caption.textContent = 'Gold outline · designated winter-sports zone. Contours every 10 m. Terrain spans ' +
    Math.round(low).toLocaleString('en') + '–' + Math.round(high).toLocaleString('en') + ' m elevation.';
  const credit = document.createElement('a');
  credit.href = 'https://www.swisstopo.admin.ch/en/height-model-swissalti3d';
  credit.textContent = 'Elevation data © swisstopo';
  const index = (x: number, z: number) => z * cols + x;
  function height(x: number, z: number) {
    const gx = x/step, gz = z/step;
    const i = Math.min(cols-2, Math.max(0,Math.floor(gx))), j = Math.min(rows-2, Math.max(0,Math.floor(gz)));
    const fx = gx-i, fz = gz-j;
    return (1-fz)*((1-fx)*elevations[index(i,j)]+fx*elevations[index(i+1,j)]) +
      fz*((1-fx)*elevations[index(i,j+1)]+fx*elevations[index(i+1,j+1)]);
  }
  function render() {
    const angle = Number(direction.value)*Math.PI/2;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const scale = Math.min(820/Math.max(width,depth), 380/(Math.max(width,depth)*0.58+(high-low)*0.82));
    const screen = (x: number, z: number, h: number) => {
      const dx = x-width/2, dz = z-depth/2, forward = dx*sin-dz*cos;
      return {x:450+(-dx*cos-dz*sin)*scale, y:232+scale*(0.58*forward-0.815*(h-(high+low)/2)), forward};
    };
    const points = elevations.map((h,i) => screen((i%cols)*step,Math.floor(i/cols)*step,h));
    const cells = [];
    for (let j=0;j<rows-1;j++) for (let i=0;i<cols-1;i++) cells.push(index(i,j));
    cells.sort((a,b)=>points[a].forward-points[b].forward);
    ctx.fillStyle='#e9efe8';
    ctx.fillRect(0,0,900,465);
    for (const i of cells) {
      const slope = (elevations[i+1]-elevations[i]+elevations[i+cols]-elevations[i]) / step;
      const light = Math.min(90,Math.max(43,75-slope*18));
      ctx.fillStyle = ctx.strokeStyle = 'hsl(157 17% ' + light + '%)';
      ctx.lineWidth=0.65;
      ctx.beginPath();
      for (const n of [i,i+1,i+cols+1,i+cols]) ctx.lineTo(points[n].x,points[n].y);
      ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    ctx.strokeStyle = '#647c72';
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    for (const i of cells) {
      const corners = [i,i+1,i+cols+1,i+cols];
      const h = corners.map(n => elevations[n]);
      for (let level=Math.ceil(Math.min(...h)/10)*10; level<=Math.max(...h); level+=10) {
        const crossings = [];
        for (let j=0; j<4; j++) {
          const k = (j+1)%4;
          if ((h[j]<level) === (h[k]<level)) continue;
          const t = (level-h[j])/(h[k]-h[j]);
          const a = points[corners[j]], b = points[corners[k]];
          crossings.push([a.x+(b.x-a.x)*t, a.y+(b.y-a.y)*t]);
        }
        for (let j=1; j<crossings.length; j+=2) {
          ctx.moveTo(crossings[j-1][0],crossings[j-1][1]);
          ctx.lineTo(crossings[j][0],crossings[j][1]);
        }
      }
    }
    ctx.stroke();
    ctx.beginPath();
    outline.forEach(([x,z],i) => {
      const [ax,az] = outline[Math.max(0,i-1)];
      const pieces = Math.max(1,Math.ceil(Math.hypot(x-ax,z-az)/step));
      for (let n=1;n<=pieces;n++) {
        const px=ax+(x-ax)*n/pieces, pz=az+(z-az)*n/pieces;
        const p=screen(px,pz,height(px,pz));
        if (i===0) ctx.moveTo(p.x,p.y); else ctx.lineTo(p.x,p.y);
      }
    });
    ctx.closePath();
    ctx.strokeStyle='#513d10'; ctx.lineWidth=6; ctx.stroke();
    ctx.strokeStyle='#ffd971'; ctx.lineWidth=3; ctx.stroke();
    ctx.strokeStyle = ctx.fillStyle = '#284238';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(24,433); ctx.lineTo(24,440); ctx.lineTo(24+100*scale,440); ctx.lineTo(24+100*scale,433);
    ctx.stroke();
    ctx.font='18px system-ui';
    ctx.fillText('100 m',24,428);
    canvas.setAttribute('aria-label', name + ' terrain seen from the ' + direction.selectedOptions[0].text.toLowerCase());
  }
  direction.onchange = render;
  render();
  container.replaceChildren(canvas, controls, caption, credit);
}
