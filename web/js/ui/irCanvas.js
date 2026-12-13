/**
 * irCanvas.js
 * Visualizes:
 * 1) Live Terrain + Climate Impulse Response (IR) decay curves (Low / Mid / High RT60)
 * 2) Real-time Stereo L/R Peak & RMS VU Meters
 */

export function drawIrCanvas(canvas, irSummary, effectiveAcoustics) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#090f18';
  ctx.fillRect(0, 0, w, h);

  // Grid lines
  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) {
    const y = (h / 4) * i;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  const eff = irSummary?.effective || effectiveAcoustics;
  if (!eff) return;

  const duration = irSummary?.durationSec || Math.max(1.2, Math.max(eff.rt60Low, eff.rt60Mid, eff.rt60High) * 1.25);

  // Draw waveform bars if IR buffer summary exists
  if (irSummary?.waveform) {
    const wf = irSummary.waveform;
    const barW = w / wf.length;
    ctx.fillStyle = 'rgba(56, 189, 248, 0.25)';
    for (let i = 0; i < wf.length; i++) {
      const bh = wf[i] * (h - 14);
      ctx.fillRect(i * barW, h - 4 - bh, Math.max(1, barW - 0.5), bh);
    }
  }

  // Draw 3-band RT60 decay curves
  const drawCurve = (rt60, color) => {
    const decay = -6.907755 / Math.max(0.05, rt60);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    for (let x = 0; x <= w; x += 3) {
      const t = (x / w) * duration;
      const amp = Math.exp(decay * t);
      const y = h - 4 - amp * (h - 16);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  };

  drawCurve(eff.rt60Low, '#f59e0b');  // Low (Amber)
  drawCurve(eff.rt60Mid, '#34d399');  // Mid (Emerald)
  drawCurve(eff.rt60High, '#38bdf8'); // High (Sky)

  // Legend
  ctx.font = '10px monospace';
  ctx.fillStyle = '#f59e0b';
  ctx.fillText(`L:${eff.rt60Low.toFixed(2)}s`, 6, 12);
  ctx.fillStyle = '#34d399';
  ctx.fillText(`M:${eff.rt60Mid.toFixed(2)}s`, 64, 12);
  ctx.fillStyle = '#38bdf8';
  ctx.fillText(`H:${eff.rt60High.toFixed(2)}s`, 122, 12);
  ctx.fillStyle = '#94a3b8';
  ctx.textAlign = 'right';
  ctx.fillText(`${duration.toFixed(1)}s`, w - 6, 12);
  ctx.textAlign = 'left';
}

export function drawStereoVu(canvas, levels) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, w, h);

  const drawBar = (y, barH, val, label) => {
    const norm = Math.min(1, Math.pow(val * 2.2, 0.7));
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, '#22c55e');
    grad.addColorStop(0.7, '#eab308');
    grad.addColorStop(1, '#ef4444');

    ctx.fillStyle = '#1e293b';
    ctx.fillRect(14, y, w - 18, barH);
    ctx.fillStyle = grad;
    ctx.fillRect(14, y, (w - 18) * norm, barH);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '9px monospace';
    ctx.fillText(label, 3, y + barH - 1);
  };

  drawBar(3, 7, levels.rmsL, 'L');
  drawBar(14, 7, levels.rmsR, 'R');
}
