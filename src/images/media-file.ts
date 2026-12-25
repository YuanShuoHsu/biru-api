export const MEDIA_FILE_TYPES = ['video', 'model'] as const;

export type MediaFileType = (typeof MEDIA_FILE_TYPES)[number];

const MEGABYTE = 1024 * 1024;

// 大小與 MIME 限制是整個 bucket 共用一組，所以不和圖片放在一起；數值要和 bucket 的設定一致
export const MEDIA_FILES: Record<
  MediaFileType,
  {
    bucket: string;
    contentType: string;
    extension: string;
    maxBytes: number;
    signature: { offset: number; text: string };
  }
> = {
  video: {
    bucket: 'biru-videos',
    contentType: 'video/mp4',
    extension: 'mp4',
    maxBytes: 20 * MEGABYTE,
    // https://www.w3.org/TR/mse-byte-stream-format-isobmff/#iso-init-segments
    signature: { offset: 4, text: 'ftyp' },
  },
  model: {
    bucket: 'biru-models',
    contentType: 'model/gltf-binary',
    extension: 'glb',
    maxBytes: 10 * MEGABYTE,
    // https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#binary-header
    signature: { offset: 0, text: 'glTF' },
  },
};
