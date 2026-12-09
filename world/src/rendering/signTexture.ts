import { CanvasTexture } from 'three';
import { bilingual, onLanguageChange } from '../../../shared-client/i18n/i18n';

export function createSignTexture(canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  background: string,
  zh: string,
  en: string) {
  const texture = new CanvasTexture(canvas);
  const draw = () => {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#f3e5c8';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '40px sans-serif';
    ctx.fillText(bilingual(zh, en), canvas.width / 2, canvas.height / 2, canvas.width - 24);
    texture.needsUpdate = true;
  };
  draw();
  texture.addEventListener('dispose', onLanguageChange(draw));
  return texture;
}
