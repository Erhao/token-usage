import { PROVIDER_META } from './model.mjs';

function roundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function barFillColor(summary) {
  if (summary.status === 'low') return '#ef4444';
  if (summary.status === 'error') return '#d97706';
  if (summary.status === 'loading' || summary.status === 'empty') return '#6b7280';
  return PROVIDER_META[summary.id].barColor;
}

function drawHorizontalBar(ctx, summary, x, y, w, h) {
  const r = h / 2;
  roundedRect(ctx, x, y, w, h, r);
  ctx.fillStyle = summary.status === 'error' ? '#4b3522' : '#2e3138';
  ctx.fill();

  if (summary.status === 'error') {
    ctx.save();
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = Math.max(1, h * 0.28);
    ctx.setLineDash([Math.max(2, h * 0.85), Math.max(1.5, h * 0.55)]);
    roundedRect(ctx, x + 0.5, y + 0.5, w - 1, h - 1, r);
    ctx.stroke();
    ctx.restore();
    return;
  }

  const ratio = summary.remaining == null ? 0.35 : Math.max(0, Math.min(1, summary.remaining / 100));
  const fillW = ratio === 0 ? 0 : Math.max(h, w * ratio);
  if (fillW > 0) {
    roundedRect(ctx, x, y, Math.min(w, fillW), h, r);
    ctx.fillStyle = barFillColor(summary);
    ctx.fill();
  }
}

function drawVerticalBar(ctx, summary, x, y, w, h) {
  const r = Math.min(w * 0.35, 3);
  roundedRect(ctx, x, y, w, h, r);
  ctx.fillStyle = summary.status === 'low' ? '#3b1d20' : '#2a2d34';
  ctx.fill();

  if (summary.status === 'error') {
    const cx = x + w / 2;
    const stemW = Math.max(1.6, w * 0.3);
    const stemH = h * 0.44;
    roundedRect(ctx, cx - stemW / 2, y + h * 0.16, stemW, stemH, stemW / 2);
    ctx.fillStyle = '#f59e0b';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, y + h * 0.77, Math.max(1, stemW * 0.62), 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  const ratio = summary.remaining == null ? 0.35 : Math.max(0, Math.min(1, summary.remaining / 100));
  const fillH = ratio === 0 ? 0 : Math.max(w * 0.45, h * ratio);
  if (fillH > 0) {
    const clampedH = Math.min(h, fillH);
    roundedRect(ctx, x, y + (h - clampedH), w, clampedH, r);
    ctx.fillStyle = barFillColor(summary);
    ctx.fill();
  }
}

function drawAtSize(presentation, size, createCanvas) {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);
  const s = size / 32;
  const active = presentation.active;

  if (presentation.mode === 'bars-badge') {
    // Upper container clears the native Chrome badge on the bottom half.
    roundedRect(ctx, 2 * s, 2 * s, 28 * s, 16 * s, 4 * s);
    ctx.fillStyle = '#18191c';
    ctx.fill();
    ctx.strokeStyle = '#484c56';
    ctx.lineWidth = Math.max(1, 1.4 * s);
    ctx.stroke();

    if (active.length === 1) {
      drawHorizontalBar(ctx, active[0], 5 * s, 7.5 * s, 22 * s, 5 * s);
    } else if (active.length === 3) {
      active.forEach((item, i) => drawHorizontalBar(ctx, item, 5 * s, (4.5 + i * 4.4) * s, 22 * s, 2.7 * s));
    } else if (active.length >= 2) {
      drawHorizontalBar(ctx, active[0], 5 * s, 5.2 * s, 22 * s, 3.6 * s);
      drawHorizontalBar(ctx, active[1], 5 * s, 11.2 * s, 22 * s, 3.6 * s);
    }
  } else {
    // Full-canvas dual vertical bars (Option B) when badge is hidden.
    roundedRect(ctx, 2 * s, 2 * s, 28 * s, 28 * s, 6 * s);
    ctx.fillStyle = '#18191c';
    ctx.fill();
    ctx.strokeStyle = '#484c56';
    ctx.lineWidth = Math.max(1, 1.4 * s);
    ctx.stroke();

    if (active.length === 1) {
      drawVerticalBar(ctx, active[0], 11 * s, 5.5 * s, 10 * s, 21 * s);
    } else if (active.length === 3) {
      active.forEach((item, i) => drawVerticalBar(ctx, item, (5.5 + i * 7.5) * s, 5.5 * s, 6 * s, 21 * s));
    } else if (active.length >= 2) {
      drawVerticalBar(ctx, active[0], 6.5 * s, 5.5 * s, 7.5 * s, 21 * s);
      drawVerticalBar(ctx, active[1], 18 * s, 5.5 * s, 7.5 * s, 21 * s);
    }
  }

  return ctx.getImageData(0, 0, size, size);
}

export function renderActionIcon(
  presentation,
  createCanvas = (w, h) => new OffscreenCanvas(w, h),
) {
  if (presentation.mode === 'static' || !presentation.active.length) return null;
  return {
    16: drawAtSize(presentation, 16, createCanvas),
    32: drawAtSize(presentation, 32, createCanvas),
  };
}
