// Small pictures for the vision tests, drawn here so no photo is stored in the repository.
import { base64Of } from '../_shared/vision/image_info.ts';
import { encodePicture, type Pixels } from '../_shared/vision/pixels.ts';

/** White, with a red block at x 80-90 %, y 10-20 %. */
export function picture(width = 400, height = 200): Pixels {
  const data = new Uint8Array(width * height * 4).fill(255);
  for (let y = Math.floor(height * 0.1); y < height * 0.2; y++) {
    for (let x = Math.floor(width * 0.8); x < width * 0.9; x++) data.set([220, 0, 0, 255], (y * width + x) * 4);
  }
  return { width, height, data };
}

export const jpegBase64 = (width = 400, height = 200) => base64Of(encodePicture(picture(width, height)));
