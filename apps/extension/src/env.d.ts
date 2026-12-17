declare const __MENG_BACKEND__: string;
declare const __MENG_DICTIONARY__: string | null;
declare const __MENG_VERSION__: string;

/** Chrome's File System Access API, which the DOM types of TypeScript leave out. */
interface FileSystemHandle {
  queryPermission(descriptor: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission(descriptor: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
}
interface OpenFilePickerOptions { types?: Array<{ description?: string; accept: Record<string, string[]> }>; excludeAcceptAllOption?: boolean; multiple?: boolean; id?: string }
interface SaveFilePickerOptions { types?: Array<{ description?: string; accept: Record<string, string[]> }>; excludeAcceptAllOption?: boolean; suggestedName?: string; id?: string; startIn?: FileSystemHandle }
interface Window {
  showOpenFilePicker?: (options?: OpenFilePickerOptions) => Promise<FileSystemFileHandle[]>;
  showSaveFilePicker?: (options?: SaveFilePickerOptions) => Promise<FileSystemFileHandle>;
}
interface DataTransferItem { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> }
