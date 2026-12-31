import * as ImagePicker from 'expo-image-picker';
import { store } from './store';

/** A photo from the phone, as base64 JPEG (scaled and compressed: it travels over the link). */
export interface Photo {
  readonly name: string;
  readonly mime: string;
  readonly b64: string;
  readonly uri: string;
}

/** Pick up to `limit` photos at once, in the order they were tapped. None: closed without picking. */
export async function pickPhotos(limit: number): Promise<readonly Photo[]> {
  const several = limit > 1;
  const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.6, base64: true, allowsMultipleSelection: several, ...(several ? { selectionLimit: limit, orderedSelection: true } : {}), exif: false });
  if (r.canceled) return [];
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  return r.assets.flatMap((a, i) => (a.base64 ? [{ name: a.fileName ?? `photo-${stamp}${i ? `-${i + 1}` : ''}.jpg`, mime: a.mimeType ?? 'image/jpeg', b64: a.base64.replace(/^data:[^,]+,/, ''), uri: a.uri }] : [])).slice(0, limit);
}

/** Photos added to the ones already there: each once, at most `max`. */
export const withPhotos = (have: readonly Photo[], added: readonly Photo[], max: number): readonly Photo[] => [...have, ...added.filter((p) => !have.some((x) => x.uri === p.uri))].slice(0, max);

/** Send a picked photo to the Mac (`put`): its `up:` ref, to name in companion.ask / companion.post. */
export const upload = (photo: Pick<Photo, 'name' | 'mime' | 'b64'>): Promise<string> => store.put(photo.name, photo.mime, photo.b64);
