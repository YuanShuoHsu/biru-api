export const IMAGE_DATA_URL_MAX_LENGTH = 600_000;

export const IMAGE_DATA_URL_PATTERN =
  /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

export const IMAGE_INPUT_PATTERN =
  /^(?:data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}|https:\/\/\S+)$/;

export const IMAGE_UPLOAD_MAX_BYTES = 1024 * 1024;

export const IMAGE_ALT_MAX_LENGTH = 160;
