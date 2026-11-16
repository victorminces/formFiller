export function drawSignature(canvas, strokes) {
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.strokeStyle = '#152126';
  context.lineWidth = 8;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  for (const points of strokes) {
    if (!points.length) continue;
    context.beginPath();
    context.moveTo(points[0].x * canvas.width, points[0].y * canvas.height);
    for (const point of points.slice(1)) context.lineTo(point.x * canvas.width, point.y * canvas.height);
    if (points.length === 1) context.lineTo(points[0].x * canvas.width + 0.1, points[0].y * canvas.height);
    context.stroke();
  }
}

export function bindSignatureCanvas(canvas, strokes, onChange) {
  let activePointer = null;
  const point = (event) => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    };
  };
  canvas.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    activePointer = event.pointerId;
    strokes.push([point(event)]);
    canvas.setPointerCapture(event.pointerId);
    drawSignature(canvas, strokes);
    onChange();
  });
  canvas.addEventListener('pointermove', (event) => {
    if (event.pointerId !== activePointer) return;
    strokes.at(-1).push(point(event));
    drawSignature(canvas, strokes);
    onChange();
  });
  const finish = (event) => {
    if (event.pointerId === activePointer) activePointer = null;
  };
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', finish);
  drawSignature(canvas, strokes);
}

export async function drawnSignatureFile(strokes) {
  if (!strokes.length) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 800;
  canvas.height = 260;
  drawSignature(canvas, strokes);
  const blob = await new Promise((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error('Could not create signature image.')), 'image/png'));
  return new File([blob], 'drawn-signature.png', { type: 'image/png' });
}
