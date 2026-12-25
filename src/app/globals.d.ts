declare const __PRACTICE__: boolean
declare module '@fontsource-variable/geist'

/** Web NFC, which only Chrome on Android has. */
declare class NDEFReader {
  write(message: { records: { recordType: string; data: string }[] }, options?: { signal?: AbortSignal }): Promise<void>
  makeReadOnly(options?: { signal?: AbortSignal }): Promise<void>
}
