import { createHash } from 'crypto';

import {
  IMAGE_DATA_URL_MAX_LENGTH,
  IMAGE_DATA_URL_PATTERN,
} from '../common/constants/image.js';

export const IMAGE_KINDS = [
  'menu',
  'banner',
  'storePhoto',
  'catalogSection',
  'catalogItem',
  'catalogModifier',
  'catalogMedia',
  'ingredient',
] as const;

export type ImageKind = (typeof IMAGE_KINDS)[number];

// 內容搬到品牌目錄前的圖片留在原前綴，由目錄列參照；已沒有對應的表，只供孤兒清理列出
export const RETIRED_IMAGE_KINDS = [
  'menuSection',
  'menuItem',
  'modifier',
] as const;

export type RetiredImageKind = (typeof RETIRED_IMAGE_KINDS)[number];

export const SWEPT_IMAGE_KINDS = [
  ...IMAGE_KINDS,
  ...RETIRED_IMAGE_KINDS,
  'user',
  'organization',
] as const;

export type SweptImageKind = (typeof SWEPT_IMAGE_KINDS)[number];

export const isStorableImageDataUrl = (image: string) =>
  image.length <= IMAGE_DATA_URL_MAX_LENGTH &&
  IMAGE_DATA_URL_PATTERN.test(image);

export const imageVersion = (image: string) =>
  createHash('sha256').update(image).digest('hex').slice(0, 16);

export const withImageUrl = <T extends { image: string | null }>({
  image,
  ...row
}: T): Omit<T, 'image'> & { imageUrl: string | null } => ({
  ...row,
  imageUrl: image,
});
