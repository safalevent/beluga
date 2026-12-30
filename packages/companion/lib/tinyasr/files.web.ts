/** The web build speaks through your computer: no model here (files.ts has the phone's). */
export const speechModelReady = (): boolean => false;
export const getSpeechModel = (_onProgress: (p: number) => void): Promise<void> => Promise.reject(new Error('Not on the web'));
export const removeSpeechModel = (): void => {};
export const removeOldModels = (): void => {};
