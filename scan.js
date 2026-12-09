// Locate a printed sheet at preview resolution, then rectify its full-resolution colour photo.
(() => {
  "use strict";

  const previewSize = 440;
  const outputSize = 3000;
  const pixelBudget = 4_500_000;
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const nextFrame = () => new Promise(resolve => setTimeout(resolve, 0));

  function loadPhoto(url) {
    return new Promise((resolve, reject) => {
      const photo = new Image();
      photo.onload = () => resolve(photo);
      photo.onerror = () => reject(new Error("영수증 사진을 읽을 수 없어요."));
      photo.src = url;
    });
  }

  function canvasOf(width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    return canvas;
  }

  function sample(photo, maxDimension, maxPixels = Infinity) {
    const w = photo.naturalWidth, h = photo.naturalHeight;
    const scale = Math.min(1, maxDimension / Math.max(w, h), Math.sqrt(maxPixels / (w * h)));
    const canvas = canvasOf(w * scale, h * scale);
    const ctx = canvas.getContext("2d", {willReadFrequently: true});
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(photo, 0, 0, canvas.width, canvas.height);
    return {canvas, ctx};
  }

  // The rolling mean joins nearby paper pixels across small print and noisy fibres.
  function smooth(values, width, height, radius) {
    const pitch = width + 1;
    const integral = new Uint32Array(pitch * (height + 1));
    for (let y = 0; y < height; y++) {
      let row = 0;
      for (let x = 0; x < width; x++) {
        row += values[y * width + x];
        integral[(y + 1) * pitch + x + 1] = integral[y * pitch + x + 1] + row;
      }
    }
    const result = new Uint8Array(values.length);
    for (let y = 0; y < height; y++) {
      const t = Math.max(0, y - radius), b = Math.min(height, y + radius + 1);
      for (let x = 0; x < width; x++) {
        const l = Math.max(0, x - radius), r = Math.min(width, x + radius + 1);
        result[y * width + x] = (integral[b * pitch + r] - integral[t * pitch + r]
          - integral[b * pitch + l] + integral[t * pitch + l]) / ((b - t) * (r - l));
      }
    }
    return result;
  }

  function thresholds(values) {
    const histogram = new Uint32Array(256);
    for (const value of values) histogram[value]++;
    function percentile(p) {
      const goal = p * values.length;
      let sum = 0;
      for (let i = 0; i < 256; i++) {
        sum += histogram[i];
        if (sum >= goal) return i;
      }
      return 255;
    }
    const low = percentile(0.06), high = percentile(0.98);
    // Above the median, keep close thresholds for a white receipt on a pale desk.
    return [...new Set([0.26, 0.43, 0.60, 0.73, 0.85, 0.94]
      .map(fraction => Math.round(low + (high - low) * fraction))
      .concat([high - 5, percentile(0.50), percentile(0.77)]))]
      .filter(value => value > 30 && value < 254);
  }

  // A convex hull needs only the left/right endpoints of each horizontal run of a component.
  function hull(points) {
    points.sort((a, b) => a.x - b.x || a.y - b.y);
    function side(list) {
      const part = [];
      for (const p of list) {
        while (part.length > 1 && cross(part.at(-2), part.at(-1), p) <= 0) part.pop();
        part.push(p);
      }
      part.pop();
      return part;
    }
    return side(points).concat(side(points.reverse()));
  }

  function quadrilateral(outline) {
    const points = hull(outline);
    while (points.length > 4) {
      let least = Infinity, index = -1;
      for (let i = 0; i < points.length; i++) {
        const n = points.length;
        const cost = Math.abs(cross(points[(i + n - 1) % n], points[i], points[(i + 1) % n]));
        if (cost < least) { least = cost; index = i; }
      }
      points.splice(index, 1);
    }
    if (points.length < 4) return null;
    const first = points.reduce((best, p, i) => p.x + p.y < points[best].x + points[best].y ? i : best, 0);
    return points.slice(first).concat(points.slice(0, first));
  }

  function scoreQuad(quad, count, image) {
    if (!quad) return 0;
    const {width, height, gray, paper, baseline} = image;
    const area = (cross(quad[0], quad[1], quad[2]) + cross(quad[0], quad[2], quad[3])) / 2;
    const fraction = area / (width * height);
    if (fraction < 0.046 || fraction > 0.96 || count / area < 0.54 || count / area > 1.18) return 0;
    const lengths = quad.map((p, i) => distance(p, quad[(i + 1) % 4]));
    const short = Math.min(...lengths);
    if (short < 20 || Math.max(...lengths) / short > 14) return 0;
    const contrast = [];
    let minSine = 1, clippedSides = 0;
    const index = (x, y) => Math.round(y) * width + Math.round(x);
    for (let i = 0; i < 4; i++) {
      const a = quad[i], b = quad[(i + 1) % 4], c = quad[(i + 2) % 4];
      minSine = Math.min(minSine, cross(a, b, c) / (lengths[i] * lengths[(i + 1) % 4]));
      const dx = b.x - a.x, dy = b.y - a.y;
      const probe = clamp(short * 0.046, 3.5, 7);
      const nx = -dy / lengths[i] * probe, ny = dx / lengths[i] * probe;
      const differences = [];
      for (let j = 2; j <= 18; j++) {
        const x = a.x + dx * j / 20, y = a.y + dy * j / 20;
        if (x - nx < 0 || y - ny < 0 || x - nx > width - 1 || y - ny > height - 1) continue;
        differences.push(paper[index(x + nx, y + ny)] - paper[index(x - nx, y - ny)]);
      }
      // Interior rectangles and large background components should not masquerade as the full sheet.
      if (differences.length < 10) {
        // A partly framed receipt can meet a photo edge. Only one complete side may
        // rely on the frame; the other three must show paper/background contrast.
        const onFrame = (a.y < 2 && b.y < 2) || (a.x < 2 && b.x < 2) ||
          (a.y > height - 3 && b.y > height - 3) || (a.x > width - 3 && b.x > width - 3);
        if (!onFrame || clippedSides || lengths[i] > short * 1.3) return 0;
        clippedSides++;
        contrast.push(15);
        continue;
      }
      differences.sort((a, b) => a - b);
      contrast.push(differences[Math.floor(differences.length / 2)]);
    }
    if (minSine < 0.54) return 0;
    contrast.sort((a, b) => a - b);
    if (contrast[0] < 4 || contrast[1] < 10 || contrast[2] < 15) return 0;
    let ink = 0, lit = 0, total = 0;
    for (let row = 1; row < 58; row++) {
      const v = row / 59;
      const l = {x: quad[0].x * (1-v) + quad[3].x * v, y: quad[0].y * (1-v) + quad[3].y * v};
      const r = {x: quad[1].x * (1-v) + quad[2].x * v, y: quad[1].y * (1-v) + quad[2].y * v};
      for (let col = 1; col < 37; col++) {
        const u = col / 38, p = index(l.x * (1-u) + r.x * u, l.y * (1-u) + r.y * u);
        total++;
        if (baseline[p] - gray[p] >= 16) ink++;
        if (gray[p] >= 105) lit++;
      }
    }
    if (ink / total < 0.004 || ink / total > 0.39 || lit / total < 0.55) return 0;
    return Math.sqrt(fraction) * minSine * (1 + Math.min(110, contrast[1]) / 80)
      * Math.min(1, count / area);
  }

  function findAtThreshold(threshold, image, queue, marked, best) {
    const {width, height, paper} = image;
    const length = paper.length;
    marked.fill(0);
    for (let seed = 0; seed < length; seed++) {
      if (marked[seed] || paper[seed] < threshold) continue;
      let head = 0, tail = 1;
      queue[0] = seed;
      marked[seed] = 1;
      while (head < tail) {
        const p = queue[head++], x = p % width;
        if (x && !marked[p-1] && paper[p-1] >= threshold) { marked[p-1] = 1; queue[tail++] = p-1; }
        if (x < width-1 && !marked[p+1] && paper[p+1] >= threshold) { marked[p+1] = 1; queue[tail++] = p+1; }
        if (p >= width && !marked[p-width] && paper[p-width] >= threshold) { marked[p-width] = 1; queue[tail++] = p-width; }
        if (p + width < length && !marked[p+width] && paper[p+width] >= threshold) { marked[p+width] = 1; queue[tail++] = p+width; }
      }
      if (tail < length * 0.04 || tail > length * 0.97) continue;
      const left = new Int16Array(height).fill(width), right = new Int16Array(height).fill(-1);
      for (let i = 0; i < tail; i++) {
        const p = queue[i], y = Math.floor(p / width), x = p - y * width;
        left[y] = Math.min(left[y], x);
        right[y] = Math.max(right[y], x);
      }
      const outline = [];
      for (let y = 0; y < height; y++) {
        if (right[y] < 0) continue;
        outline.push({x: left[y], y});
        if (right[y] !== left[y]) outline.push({x: right[y], y});
      }
      const quad = quadrilateral(outline);
      const score = scoreQuad(quad, tail, image);
      if (score > best.score) { best.corners = quad; best.score = score; }
    }
  }

  // The threshold hull is deliberately coarse. Align each side to the actual
  // paper/background transition; a median slope limits the effect of print, shadows and folds.
  function refineEdges(quad, {paper, width, height}) {
    const median = values => values.sort((a,b) => a-b)[Math.floor(values.length/2)];
    const brightness = (x,y) => {
      if (x<0 || y<0 || x>width-1 || y>height-1) return NaN;
      const ix = Math.floor(x), iy = Math.floor(y), tx = x-ix, ty = y-iy;
      const top = iy*width, bottom = Math.min(iy+1,height-1)*width, right = Math.min(ix+1,width-1);
      return (1-ty)*((1-tx)*paper[top+ix]+tx*paper[top+right]) +
        ty*((1-tx)*paper[bottom+ix]+tx*paper[bottom+right]);
    };
    const lines = quad.map((a,i) => {
      const b = quad[(i+1)%4], dx=b.x-a.x, dy=b.y-a.y, len=Math.hypot(dx,dy);
      const nx=-dy/len, ny=dx/len, samples=[];
      for (let j=2; j<=28; j++) {
        const t=j/30, x=a.x+dx*t, y=a.y+dy*t;
        let peak=4, bestOffset=null;
        const search = Math.min(24, Math.max(6, len*.055));
        for (let n=-search; n<=search; n+=0.5) {
          const delta = brightness(x+nx*(n+2),y+ny*(n+2)) - brightness(x+nx*(n-2),y+ny*(n-2));
          if (delta>peak) {peak=delta;bestOffset=n;}
        }
        if (bestOffset!==null) samples.push({t, offset:bestOffset});
      }
      let start=0, end=0;
      if (samples.length>=15) {
        const slopes=[];
        for(let j=0;j<samples.length;j++) for(let k=j+1;k<samples.length;k++){
          const dt=samples[k].t-samples[j].t;
          if(dt>.25) slopes.push((samples[k].offset-samples[j].offset)/dt);
        }
        const slope=median(slopes);
        start=clamp(median(samples.map(p=>p.offset-slope*p.t)),-24,24);
        end=clamp(start+slope,-24,24);
      }
      // Half a preview pixel outside the edge retains the printed sheet at small resolutions.
      return {p:{x:a.x+nx*(start-.5),y:a.y+ny*(start-.5)}, dx:dx+nx*(end-start), dy:dy+ny*(end-start)};
    });
    const refined=quad.map((q,i)=>{
      const a=lines[(i+3)%4], b=lines[i], den=a.dx*b.dy-a.dy*b.dx;
      if(Math.abs(den)<1e-4) return q;
      const t=((b.p.x-a.p.x)*b.dy-(b.p.y-a.p.y)*b.dx)/den;
      const p={x:a.p.x+t*a.dx,y:a.p.y+t*a.dy};
      return distance(q,p)<=28 ? p : q;
    });
    return refined.every((p,i)=>cross(p,refined[(i+1)%4],refined[(i+2)%4])>0) ? refined : quad;
  }

  async function detect(url) {
    const photo = await loadPhoto(url);
    const {canvas, ctx} = sample(photo, previewSize);
    const {width, height} = canvas;
    const data = ctx.getImageData(0, 0, width, height).data;
    const gray = new Uint8Array(width * height), neutral = new Uint8Array(gray.length);
    for (let i = 0; i < gray.length; i++) {
      const r = data[i*4], g = data[i*4+1], b = data[i*4+2];
      gray[i] = (r * 77 + g * 150 + b * 29) >>> 8;
      neutral[i] = Math.max(0, gray[i] - (Math.max(r,g,b) - Math.min(r,g,b)) * 0.40);
    }
    const paper = smooth(neutral, width, height, 2);
    const image = {width, height, paper, gray, baseline: smooth(gray, width, height, 5)};
    const queue = new Int32Array(gray.length), marked = new Uint8Array(gray.length);
    const best = {score: 0, corners: null};
    let lastYield = performance.now();
    for (const value of thresholds(paper)) {
      findAtThreshold(value, image, queue, marked, best);
      if (performance.now() - lastYield > 20) { await nextFrame(); lastYield = performance.now(); }
    }
    if (!best.corners) return {corners: null};
    const corners = refineEdges(best.corners, image).map(p => ({
      x: clamp(p.x / (width - 1), 0, 1),
      y: clamp(p.y / (height - 1), 0, 1),
    }));
    return {corners};
  }

  function rotate(canvas, rotation) {
    const angle = ((rotation % 360) + 360) % 360;
    if (angle === 0) return canvas;
    if (![90, 180, 270].includes(angle)) throw new Error("회전 각도를 확인해 주세요.");
    const sideways = angle === 90 || angle === 270;
    const output = canvasOf(sideways ? canvas.height : canvas.width, sideways ? canvas.width : canvas.height);
    const ctx = output.getContext("2d");
    ctx.translate(output.width / 2, output.height / 2);
    ctx.rotate(angle * Math.PI / 180);
    ctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
    return output;
  }

  async function crop(url, corners, rotation = 0) {
    const photo = await loadPhoto(url);
    if (corners == null && rotation % 360 === 0 && /^data:image\/jpeg[;,]/i.test(url)) return url;
    const {canvas, ctx} = sample(photo, outputSize, pixelBudget);
    if (corners == null) return rotate(canvas, rotation).toDataURL("image/jpeg", .94);
    const invalid = () => new Error("네 모서리를 영수증 가장자리에 순서대로 맞춰 주세요.");
    if (!Array.isArray(corners) || corners.length !== 4 || corners.some(p =>
      !p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1
    )) throw invalid();
    const {width: sw, height: sh} = canvas;
    const points = corners.map(p => ({x: p.x * (sw-1), y: p.y * (sh-1)}));
    if (points.some((p, i) => cross(p, points[(i+1)%4], points[(i+2)%4]) < 4)) throw invalid();
    const [p0, p1, p2, p3] = points;
    const w = Math.max(distance(p0,p1), distance(p2,p3)), h = Math.max(distance(p1,p2), distance(p3,p0));
    if (Math.min(w, h) < 8) throw invalid();
    const factor = Math.min(1, outputSize / Math.max(w,h), Math.sqrt(pixelBudget / (w*h)));
    const output = canvasOf(w*factor, h*factor), dest = output.getContext("2d");
    const {width, height} = output;
    const src = ctx.getImageData(0, 0, sw, sh).data;
    const pixels = dest.createImageData(width, height), dst = pixels.data;
    // Inverse homography from a unit square to the four source corners.
    const dx1 = p1.x-p2.x, dx2 = p3.x-p2.x, dy1 = p1.y-p2.y, dy2 = p3.y-p2.y;
    const sx = p0.x-p1.x+p2.x-p3.x, sy = p0.y-p1.y+p2.y-p3.y;
    const den = dx1*dy2 - dx2*dy1;
    const g = (sx*dy2 - dx2*sy)/den, k = (dx1*sy - sx*dy1)/den;
    const a = p1.x-p0.x+g*p1.x, b = p3.x-p0.x+k*p3.x;
    const d = p1.y-p0.y+g*p1.y, e = p3.y-p0.y+k*p3.y;
    let lastYield = performance.now();
    for (let y = 0; y < height; y++) {
      const v = (y+.5)/height, bx = b*v+p0.x, by = e*v+p0.y, base = k*v+1;
      for (let x = 0; x < width; x++) {
        const u = (x+.5)/width, inv = 1/(g*u+base);
        const fx = clamp((a*u+bx)*inv, 0, sw-1), fy = clamp((d*u+by)*inv, 0, sh-1);
        const ix = Math.floor(fx), iy = Math.floor(fy), tx = fx-ix, ty = fy-iy;
        const tl = (iy*sw+ix)*4, tr = tl+(ix<sw-1?4:0);
        const down = iy<sh-1 ? sw*4 : 0, pos = (y*width+x)*4;
        for (let channel = 0; channel < 3; channel++) {
          dst[pos+channel] = (1-ty)*((1-tx)*src[tl+channel]+tx*src[tr+channel])
            + ty*((1-tx)*src[tl+down+channel]+tx*src[tr+down+channel]);
        }
        dst[pos+3] = 255;
      }
      if (y % 48 === 0 && performance.now()-lastYield > 22) { await nextFrame(); lastYield = performance.now(); }
    }
    dest.putImageData(pixels, 0, 0);
    return rotate(output, rotation).toDataURL("image/jpeg", .94);
  }

  window.ReceiptScan = Object.freeze({detect, crop});
})();



