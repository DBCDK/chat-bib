// Gemma counts nine patches of 16 by 16 pixels as one picture token.
// It uses up to 280 picture tokens and two more to mark the ends.
export function gemmaImageTokens(width: number, height: number): number {
  const scale = Math.sqrt((280 * 9) / ((height / 16) * (width / 16)));
  const h = Math.max(48, Math.floor((height * scale) / 48) * 48);
  const w = Math.max(48, Math.floor((width * scale) / 48) * 48);
  return Math.min(((h / 16) * (w / 16)) / 9, 280) + 2;
}

// Read the width and height from the JPEG header to avoid drawing the picture
// again.
export function imageTokensFromUrl(url: string): number {
  try {
    if (!url.startsWith("data:image/jpeg;base64,")) return 300;
    const start = url.indexOf(",") + 1;
    // A colour profile can sit before the size and take a few thousand bytes.
    // So read enough to get past it.
    const data = atob(url.slice(start, start + 16384));
    const byte = (at: number) => data.charCodeAt(at);
    const word = (at: number) => byte(at) * 256 + byte(at + 1);
    if (word(0) !== 0xffd8) return 300;
    let offset = 2;
    while (offset + 3 < data.length) {
      if (byte(offset) !== 0xff) break;
      while (byte(offset) === 0xff) offset += 1;
      const marker = byte(offset++);
      if (marker === 0xda || marker === 0xd9) break;
      const length = word(offset);
      if (length < 2 || offset + length > data.length) break;
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        ![0xc4, 0xc8, 0xcc].includes(marker) &&
        length >= 8
      ) {
        const height = word(offset + 3);
        const width = word(offset + 5);
        if (width > 0 && height > 0) return gemmaImageTokens(width, height);
        break;
      }
      offset += length;
    }
  } catch {
    // Fall back to the usual estimate if the saved JPEG can't be read.
  }
  return 300;
}
