// A short live input meter. Nothing is drawn from stored text.
export function waveform(canvas) {
  const ctx = canvas.getContext('2d');
  const bins = new Float32Array(180);
  let width, height, frame, max = 0, last = 0;

  function draw() {
    frame = null;
    if (!width || !height) return;
    const step = 4;
    const count = Math.min(179, Math.floor(width / step) | 1);
    const center = height / 2;
    const left = (width - step * (count-1))/2;
    const color = ctx.createLinearGradient(0,0,width,0);
    color.addColorStop(0,'#2697ff75');
    color.addColorStop(.45,'#0071e3');
    color.addColorStop(1,'#2195ff');
    ctx.clearRect(0, 0, width, height);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const amount = bins[bins.length-count+i];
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
