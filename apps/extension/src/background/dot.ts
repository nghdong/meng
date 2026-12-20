/** The still red dot on Meng's toolbar icon after an update (`NewsState.dot`). Chrome's own badge is a text pill, too loud for this, so the dot is drawn into the
 *  icon itself: the packaged icon with a small red circle in its top right corner, ringed in white so it reads on a dark toolbar too. */
const SIZES = [16, 32] as const;
const ICON = (size: number): string => `icons/icon-${size}.png`;

export async function paintDot(on: boolean): Promise<void> {
  if (!on) return chrome.action.setIcon({ path: Object.fromEntries(SIZES.map((size) => [size, ICON(size)])) });
  const imageData: Record<string, ImageData> = {};
  for (const size of SIZES) {
    const bitmap = await createImageBitmap(await (await fetch(chrome.runtime.getURL(ICON(size)))).blob());
    const canvas = new OffscreenCanvas(size, size);
    const pen = canvas.getContext('2d')!;
    pen.drawImage(bitmap, 0, 0, size, size);
    const radius = size * 0.2;
    const [x, y] = [size - radius - size * 0.03, radius + size * 0.03];
    pen.beginPath();
    pen.arc(x, y, radius + size * 0.06, 0, Math.PI * 2);
    pen.fillStyle = '#ffffff';
    pen.fill();
    pen.beginPath();
    pen.arc(x, y, radius, 0, Math.PI * 2);
    pen.fillStyle = '#c62a1a';
    pen.fill();
    imageData[size] = pen.getImageData(0, 0, size, size);
  }
  await chrome.action.setIcon({ imageData });
}
