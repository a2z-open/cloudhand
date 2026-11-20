import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { screenshotByteLimit, screenshotEdgeLimit, screenshotTypes } from '../src/composerFiles.js';

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const maxBase64Length = Math.ceil(screenshotByteLimit / 3) * 4;
export const screenshotPrompt = 'Describe the attached screenshot.';

function pngDimensions(bytes) {
  if (!bytes.subarray(0, 8).equals(pngSignature)) return;
  let dimensions;
  let hasData = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const checksum = offset + 8 + length;
    if (checksum + 4 > bytes.length || crc32(bytes.subarray(offset + 4, checksum)) !== bytes.readUInt32BE(checksum)) return;
    if (offset === 8) {
      if (type !== 'IHDR' || length !== 13) return;
      dimensions = [bytes.readUInt32BE(offset + 8), bytes.readUInt32BE(offset + 12)];
    } else if (type === 'IHDR' || type === 'acTL') {
      return;
    } else if (type === 'IDAT' && length) {
      hasData = true;
    } else if (type === 'IEND') {
      return hasData && length === 0 && checksum + 4 === bytes.length ? dimensions : undefined;
    }
    offset = checksum + 4;
  }
}

function jpegDimensions(bytes) {
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return;
  let dimensions;
  for (let offset = 2; offset + 3 < bytes.length;) {
    if (bytes[offset++] !== 0xff) return;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (offset + 2 > bytes.length) return;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) return;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (dimensions || length < 11 || bytes[offset + 2] !== 8) return;
      dimensions = [bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3)];
    } else if (marker === 0xda) {
      return offset + length < bytes.length - 2 ? dimensions : undefined;
    }
    offset += length;
  }
}

export function validateScreenshot(image) {
  const { name, mediaType, base64 } = image ?? {};
  if (typeof name !== 'string' || !name.trim() || Buffer.byteLength(name) > 160 || /[\x00-\x1f\x7f]/.test(name) ||
      !screenshotTypes.includes(mediaType) || typeof base64 !== 'string' || !base64.length) {
    return { error: 'Attach one PNG or JPEG screenshot with a valid file name.' };
  }
  if (base64.length > maxBase64Length) return { status: 413, error: 'A screenshot can be up to 1 MB.' };
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length > screenshotByteLimit) return { status: 413, error: 'A screenshot can be up to 1 MB.' };
  if (bytes.toString('base64') !== base64) return { error: 'The screenshot has invalid image data.' };
  const dimensions = mediaType === 'image/png' ? pngDimensions(bytes) : jpegDimensions(bytes);
  if (!dimensions || dimensions.some(edge => !edge)) return { error: 'The screenshot has invalid image data.' };
  if (dimensions.some(edge => edge > screenshotEdgeLimit)) {
    return { status: 413, error: `A screenshot can be up to ${screenshotEdgeLimit} pixels per side.` };
  }
  const digest = createHash('sha256').update(mediaType).update(bytes).digest('hex');
  return { name, mediaType, bytes, digest };
}
