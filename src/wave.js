// Only keep a short envelope for the live meter. The idle artwork is a
// separate, static glyph that never stands in for data from a saved note.
export function waveform(canvas) {
  const ctx = canvas.getContext('2d');
  const bins = new Float32Array(180);
  let width, height, frame, max = 0, last = 0;

  function draw() {
    frame = null;
    if (!width || !height) return;
    const idle = document.body.dataset.view === 'draft';
    const step = idle ? Math.max(4.4, width/132) : 4;
    const count = Math.min(179, Math.floor(width / step) | 1);
    const center = height / 2;
    const left = (width - step * (count-1))/2;
    const color = ctx.createLinearGradient(0,0,width,0);
    color.addColorStop(0,'#ff665650');
    color.addColorStop(.18,'#ff5a41');
    color.addColorStop(.45,'#ff3b30');
    color.addColorStop(.72,'#ff3058');
    color.addColorStop(1,'#ff436a50');
    ctx.clearRect(0, 0, width, height);
    ctx.lineWidth = idle ? step * .58 : 2.5;
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const t = count > 1 ? i / (count - 1) : .5;
      const bell = (x,s) => Math.exp(-(((t-x)/s)**2));
      const shape = .18*bell(.17,.046) + .5*bell(.305,.055) + .98*bell(.464,.068) +
        .32*bell(.57,.026) + .68*bell(.68,.06) + .2*bell(.82,.038);
      const texture = .34 + .42 * Math.sin(i*1.73)**2 + .24 * Math.cos(i*.73)**2;
      const amount = idle ? shape * texture : bins[bins.length-count+i];
      const h = Math.max(.15, amount * (center-2));
      const x = left + step*i;
      ctx.moveTo(x, center-h);
      ctx.lineTo(x, center+h);
    }
    ctx.stroke();
  }

  new ResizeObserver(() => {
    const ratio = Math.min(3,window.devicePixelRatio || 1);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio,0,0,ratio,0,0);
    draw();
  }).observe(canvas);

  return value => {
    if (value === null) {
      bins.fill(0);
      max = 0;
    } else {
      max = Math.max(max,value);
      const now = performance.now();
      if (now - last < 46) return;
      last = now;
      bins.copyWithin(0,1);
      bins[bins.length-1] = max;
      max = 0;
    }
    if (!frame) frame = requestAnimationFrame(draw);
  };
}
