import { el, iconEl } from '../../interface/components/index.js';

export function control(icon, label, onClick) {
  const button = el('button', 'xs-call-control');
  button.type = 'button';
  button.append(iconEl(icon), el('span', 'xs-call-label', label));
  if (onClick) button.onclick = onClick;
  return button;
}

// Paint the ribbons once. Only the composited canvas moves during the call.
export function voiceOrb() {
  const canvas = el('canvas', 'xs-call-orb');
  canvas.width = canvas.height = 576;
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  ctx.translate(288, 288);
  const base = ctx.createLinearGradient(-140, -240, 100, 300);
  ['#faffff', '#90e7ff', '#4784ff', '#8c80fb', '#e5eaff'].forEach((color, i) => base.addColorStop(i / 4, color));
  ctx.fillStyle = base;
  ctx.fillRect(-288, -288, 576, 576);
  for (let k = 0; k < 3; k++) {
    for (let j = 0; j < 270; j++) {
      const f = j / 270;
      ctx.beginPath();
      for (let x = -300; x <= 300; x += 5) {
        ctx.lineTo(x, 110 * Math.sin(3.4 * x / 300 + f * 2 + k * 2) + 160 * (f - .5) + 80 * (k - 1));
      }
      ctx.strokeStyle = `rgba(255,255,255,${.05 + .57 * f ** 6})`;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
  }
  const edge = ctx.createRadialGradient(0, 0, 80, 0, 0, 288);
  edge.addColorStop(0, '#fff0');
  edge.addColorStop(.77, '#ffffff25');
  edge.addColorStop(1, '#ffffffea');
  ctx.fillStyle = edge;
  ctx.fillRect(-288, -288, 576, 576);
  return canvas;
}
