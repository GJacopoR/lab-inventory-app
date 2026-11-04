// Vitest setup file
import '@testing-library/jest-dom';

// Mock File constructor for tests
global.File = class File {
  constructor(
    public readonly bits: BlobPart[],
    public readonly name: string,
    public readonly options?: FilePropertyBag
  ) {}
} as any;

// Mock FileReader - minimal implementation for tests
const MockFileReader: any = class {
  onload: any = null;
  onerror: any = null;
  result: string | ArrayBuffer | null = null;

  addEventListener() { /* noop */ }
  removeEventListener() { /* noop */ }
  dispatchEvent() { return true; }

  readAsDataURL() {
    setTimeout(() => {
      this.result = 'data:application/pdf;base64,dummy';
      if (this.onload) this.onload({} as any);
    }, 0);
  }
};

global.FileReader = MockFileReader;