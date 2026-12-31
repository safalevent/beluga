import { requireOptionalNativeModule } from 'expo';

/**
 * A PDF's pages as pictures (BLG-1978), on Android only (modules/pdf-pages/android): an iPhone's web
 * view shows a PDF itself, and the web build has none. `available` is false there.
 */
interface Native {
  open(uri: string): Promise<number[]>;
  draw(uri: string, page: number, width: number): Promise<string>;
}

const native = requireOptionalNativeModule<Native>('PdfPages');
const missing = (): Promise<never> => Promise.reject(new Error('Not on this phone'));

export const pdfPages = {
  available: native !== null,
  /** Each page's height for a width of 1 (a fetched file in the app's cache). */
  open: (uri: string): Promise<number[]> => native?.open(uri) ?? missing(),
  /** One page (from 0) as a picture this many pixels wide → its file. */
  draw: (uri: string, page: number, width: number): Promise<string> => native?.draw(uri, page, width) ?? missing(),
};
