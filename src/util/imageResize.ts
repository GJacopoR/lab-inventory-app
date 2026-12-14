/**
 * Foto pronte per l'OCR, nel browser e senza dipendenze (D42).
 *
 * I telefoni producono foto da 12 a 200 megapixel; il servizio OCR rifiuta oltre ~179 MP
 * (limite di Pillow) e non applica l'orientamento EXIF. Prima dell'upload: lato massimo
 * UPLOAD_MAX_SIDE e orientamento EXIF applicato ai pixel. Un'immagine già piccola e dritta
 * resta il file originale; un errore di decodifica lascia il file originale (il server
 * risponde comunque con un messaggio chiaro).
 */

export const UPLOAD_MAX_SIDE = 4000;
const JPEG_QUALITY = 0.9;

export interface ImageInfo {
  width: number;
  height: number;
  /** Orientamento EXIF 1-8 (1 = dritta). */
  orientation: number;
}

export interface PreparedUpload {
  file: File;
  /** Presente se l'immagine è stata ridotta o raddrizzata. */
  changed?: { from: [number, number]; to: [number, number]; rotated: boolean };
}

/** Dimensioni e orientamento EXIF dall'intestazione di un JPEG; null se non è un JPEG valido. */
export function readJpegInfo(buffer: ArrayBuffer): ImageInfo | null {
  const v = new DataView(buffer);
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return null;
  let orientation = 1;
  let offset = 2;
  while (offset + 4 <= v.byteLength) {
    if (v.getUint8(offset) !== 0xff) return null;
    const marker = v.getUint8(offset + 1);
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      offset += 2;
      continue;
    }
    const length = v.getUint16(offset + 2);
    if (marker === 0xe1 && offset + 10 <= v.byteLength && v.getUint32(offset + 4) === 0x45786966) {
      orientation = readExifOrientation(v, offset + 10) ?? orientation; // "Exif\0\0" + TIFF
    }
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof && offset + 9 <= v.byteLength) {
      return { height: v.getUint16(offset + 5), width: v.getUint16(offset + 7), orientation };
    }
    if (marker === 0xda) return null; // dati immagine senza SOF prima: non valido
    offset += 2 + length;
  }
  return null;
}

function readExifOrientation(v: DataView, tiff: number): number | null {
  if (tiff + 8 > v.byteLength) return null;
  const little = v.getUint16(tiff) === 0x4949;
  const u16 = (o: number) => v.getUint16(o, little);
  const u32 = (o: number) => v.getUint32(o, little);
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > v.byteLength) return null;
  const entries = u16(ifd);
  for (let i = 0; i < entries; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > v.byteLength) return null;
    if (u16(e) === 0x0112) {
      const value = u16(e + 8);
      return value >= 1 && value <= 8 ? value : null;
    }
  }
  return null;
}

/** Dimensioni di un PNG (IHDR); null se non è un PNG. */
export function readPngInfo(buffer: ArrayBuffer): ImageInfo | null {
  const v = new DataView(buffer);
  if (v.byteLength < 24 || v.getUint32(0) !== 0x89504e47 || v.getUint32(12) !== 0x49484452) return null;
  return { width: v.getUint32(16), height: v.getUint32(20), orientation: 1 };
}

/**
 * Dimensioni finali (già orientate) o null se il file va bene così.
 * Orientamenti 5-8 scambiano larghezza e altezza.
 */
export function planResize(info: ImageInfo, maxSide = UPLOAD_MAX_SIDE): { width: number; height: number } | null {
  const swap = info.orientation >= 5;
  const w = swap ? info.height : info.width;
  const h = swap ? info.width : info.height;
  const scale = Math.min(1, maxSide / Math.max(w, h));
  if (scale === 1 && info.orientation === 1) return null;
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

function blobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

async function readHead(file: File, bytes: number): Promise<ArrayBuffer> {
  return blobToArrayBuffer(typeof file.slice === 'function' ? file.slice(0, bytes) : file);
}

async function decode(file: File, target: { width: number; height: number }): Promise<CanvasImageSource & { width: number; height: number }> {
  if (typeof createImageBitmap === 'function') {
    try {
      // Decodifica già ridotta (niente bitmap da 200 MP in memoria) e orientata dall'EXIF.
      return await createImageBitmap(file, { imageOrientation: 'from-image', resizeWidth: target.width, resizeQuality: 'high' });
    } catch {
      try {
        return await createImageBitmap(file, { imageOrientation: 'from-image' });
      } catch {
        // Si prova con <img> sotto.
      }
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode(); // i browser applicano l'orientamento EXIF alle <img>
    return Object.assign(img, { width: img.naturalWidth, height: img.naturalHeight });
  } finally {
    URL.revokeObjectURL(url);
  }
}

function toBlob(canvas: HTMLCanvasElement, type: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob'))), type, JPEG_QUALITY);
  });
}

/** File da caricare: ridotto e raddrizzato se serve, altrimenti l'originale. */
export async function prepareImageForUpload(file: File, maxSide = UPLOAD_MAX_SIDE): Promise<PreparedUpload> {
  if (file.type !== 'image/jpeg' && file.type !== 'image/png') return { file };
  try {
    let head = await readHead(file, 512 * 1024);
    let info = file.type === 'image/jpeg' ? readJpegInfo(head) : readPngInfo(head);
    if (!info && file.type === 'image/jpeg' && file.size > head.byteLength) {
      head = await blobToArrayBuffer(file); // intestazioni molto lunghe (miniature, profili colore)
      info = readJpegInfo(head);
    }
    if (!info) return { file };
    const target = planResize(info, maxSide);
    if (!target) return { file };

    const source = await decode(file, target);
    // La decodifica può restituire un'immagine più grande del previsto (resize non supportato):
    // la scala finale la decide sempre il canvas.
    const scale = Math.min(1, maxSide / Math.max(source.width, source.height));
    const width = Math.max(1, Math.round(source.width * scale));
    const height = Math.max(1, Math.round(source.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { file };
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, width, height);
    if ('close' in source && typeof (source as ImageBitmap).close === 'function') (source as ImageBitmap).close();
    const blob = await toBlob(canvas, file.type);
    return {
      file: new File([blob], file.name, { type: file.type, lastModified: file.lastModified }),
      changed: { from: [info.width, info.height], to: [width, height], rotated: info.orientation !== 1 },
    };
  } catch {
    return { file };
  }
}
