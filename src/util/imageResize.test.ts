// D42: foto ridotte (lato massimo 4000 px) e raddrizzate (EXIF) prima dell'upload, senza dipendenze.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { planResize, prepareImageForUpload, readJpegInfo, readPngInfo, UPLOAD_MAX_SIDE } from './imageResize';

/** JPEG minimo: SOI, APP1 Exif con orientamento (facoltativo), SOF0 con le dimensioni. */
function jpeg(width: number, height: number, orientation?: number, little = false): Uint8Array {
  const parts: number[] = [0xff, 0xd8];
  if (orientation) {
    const u16 = (n: number) => (little ? [n & 0xff, n >> 8] : [n >> 8, n & 0xff]);
    const u32 = (n: number) => (little ? [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24] : [n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
    const tiff = [...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(8), ...u16(1), ...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0, ...u32(0)];
    const payload = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
    const len = payload.length + 2;
    parts.push(0xff, 0xe1, len >> 8, len & 0xff, ...payload);
  }
  parts.push(0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1);
  parts.push(0xff, 0xda, 0, 2, 0xff, 0xd9);
  return new Uint8Array(parts);
}

function png(width: number, height: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer as ArrayBuffer).setUint32(16, width);
  new DataView(b.buffer as ArrayBuffer).setUint32(20, height);
  return b;
}

afterEach(() => {
  vi.restoreAllMocks();
});

// src/test/setup.ts sostituisce File e FileReader con versioni minime: qui un file finto con
// slice e arrayBuffer, come nei browser.
function fakeFile(bytes: Uint8Array, name: string, type: string): File {
  return {
    name, type, size: bytes.length, lastModified: 0,
    slice: (start?: number, end?: number) => fakeFile(bytes.slice(start, end), name, type),
    arrayBuffer: async () => bytes.slice().buffer as ArrayBuffer,
  } as unknown as File;
}

describe('intestazioni', () => {
  it('JPEG: dimensioni e orientamento EXIF (big e little endian)', () => {
    expect(readJpegInfo(jpeg(16320, 12240).buffer as ArrayBuffer)).toEqual({ width: 16320, height: 12240, orientation: 1 });
    expect(readJpegInfo(jpeg(4032, 3024, 6).buffer as ArrayBuffer)).toEqual({ width: 4032, height: 3024, orientation: 6 });
    expect(readJpegInfo(jpeg(4032, 3024, 8, true).buffer as ArrayBuffer)).toEqual({ width: 4032, height: 3024, orientation: 8 });
    expect(readJpegInfo(new Uint8Array([1, 2, 3, 4]).buffer as ArrayBuffer)).toBeNull();
  });
  it('PNG: dimensioni da IHDR', () => {
    expect(readPngInfo(png(5000, 3000).buffer as ArrayBuffer)).toEqual({ width: 5000, height: 3000, orientation: 1 });
    expect(readPngInfo(jpeg(10, 10).buffer as ArrayBuffer)).toBeNull();
  });
});

describe('planResize', () => {
  it('lato massimo 4000 px, proporzioni conservate', () => {
    expect(planResize({ width: 16320, height: 12240, orientation: 1 })).toEqual({ width: 4000, height: 3000 });
    expect(planResize({ width: 8000, height: 6000, orientation: 1 })).toEqual({ width: 4000, height: 3000 });
  });
  it('orientamenti 5-8 scambiano i lati; una foto girata ma piccola si raddrizza comunque', () => {
    expect(planResize({ width: 8064, height: 6048, orientation: 6 })).toEqual({ width: 3000, height: 4000 });
    expect(planResize({ width: 4032, height: 3024, orientation: 6 })).toEqual({ width: 3000, height: 4000 });
    expect(planResize({ width: 1000, height: 800, orientation: 3 })).toEqual({ width: 1000, height: 800 });
  });
  it('immagine piccola e dritta: nessuna modifica', () => {
    expect(planResize({ width: 4000, height: 3000, orientation: 1 })).toBeNull();
    expect(UPLOAD_MAX_SIDE).toBe(4000);
  });
});

describe('prepareImageForUpload', () => {
  it('PDF e immagini piccole e dritte: file originale', async () => {
    const pdf = fakeFile(new Uint8Array([0x25, 0x50]), 'a.pdf', 'application/pdf');
    expect((await prepareImageForUpload(pdf)).file).toBe(pdf);
    const small = fakeFile(jpeg(1200, 900), 'b.jpg', 'image/jpeg');
    expect(await prepareImageForUpload(small)).toEqual({ file: small });
  });

  it('foto da 200 MP: decodifica ridotta e orientata, canvas 4000x3000, nuovo JPEG con lo stesso nome', async () => {
    const bitmap = { width: 4000, height: 3000, close: vi.fn() };
    const cib = vi.fn(async () => bitmap);
    vi.stubGlobal('createImageBitmap', cib);
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage, imageSmoothingQuality: 'low' } as any);
    const encoded: { size?: string; type?: string; blob?: Blob } = {};
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb: BlobCallback, type?: string) {
      encoded.size = `${this.width}x${this.height}`;
      encoded.type = type;
      encoded.blob = new Blob(['jpeg'], { type });
      cb(encoded.blob);
    });
    const big = fakeFile(jpeg(16320, 12240), 'foto.jpg', 'image/jpeg');
    const out = await prepareImageForUpload(big);
    expect(cib).toHaveBeenCalledWith(big, { imageOrientation: 'from-image', resizeWidth: 4000, resizeQuality: 'high' });
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 4000, 3000);
    expect(bitmap.close).toHaveBeenCalled();
    expect(out.changed).toEqual({ from: [16320, 12240], to: [4000, 3000], rotated: false });
    expect(encoded).toMatchObject({ size: '4000x3000', type: 'image/jpeg' });
    // File costruito con il blob del canvas, stesso nome e tipo (File è simulato nei test).
    expect(out.file.name).toBe('foto.jpg');
    expect((out.file as any).bits).toEqual([encoded.blob]);
    expect((out.file as any).options.type).toBe('image/jpeg');
    vi.unstubAllGlobals();
  });

  it('decodifica non riuscita: file originale (il server risponde con un messaggio chiaro)', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('decode'); }));
    (Image.prototype as any).decode = vi.fn().mockRejectedValue(new Error('decode')); // assente in jsdom
    const big = fakeFile(jpeg(16320, 12240), 'foto.jpg', 'image/jpeg');
    expect(await prepareImageForUpload(big)).toEqual({ file: big });
    vi.unstubAllGlobals();
  });
});
