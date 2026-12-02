// Как «навести» картинку, чтобы главное на ней (обычно лицо) было хорошо видно в рамке любой формы.

/**
 * @param frame  { w, h } — размер рамки
 * @param image  { w, h } — настоящий размер картинки
 * @param focus  [x, y] в процентах — главное место на картинке
 * @param aimY   на какой высоте рамки (0…1) оно должно оказаться; по ширине — всегда по центру
 * @returns { x, y } — сдвиг картинки в пикселях (для object-position); картинка заполняет рамку целиком
 */
export function aimPosition(frame, image, focus = [50, 38], aimY = 0.5) {
  const scale = Math.max(frame.w / image.w, frame.h / image.h);
  const clamp = (v, min) => Math.min(0, Math.max(min, v));
  return {
    x: clamp(frame.w / 2 - (focus[0] / 100) * image.w * scale, frame.w - image.w * scale),
    y: clamp(aimY * frame.h - (focus[1] / 100) * image.h * scale, frame.h - image.h * scale),
  };
}
