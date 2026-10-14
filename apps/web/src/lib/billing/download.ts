import { saveFile } from '$lib/files/save';

/** Hand a downloaded file to the user under `filename` (`$lib/files/save`). */
export function saveBlob(blob: Blob, filename: string): Promise<void> {
  return saveFile(blob, filename);
}
