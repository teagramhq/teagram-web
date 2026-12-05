const webpDataUrl = document.createElement('canvas').toDataURL('image/webp');
const IS_WEBP_SUPPORTED = typeof webpDataUrl === 'string' && webpDataUrl.startsWith('data:image/webp');

export default IS_WEBP_SUPPORTED;
