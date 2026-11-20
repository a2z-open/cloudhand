export const cloudFileLimit = 4;
export const cloudFileByteLimit = 8000;
export const screenshotByteLimit = 1024 * 1024;
export const screenshotEdgeLimit = 1920;
export const screenshotInputLimit = 20 * 1024 * 1024;
export const chatBodyLimit = 64 * 1024;
export const screenshotChatBodyLimit = chatBodyLimit + Math.ceil(screenshotByteLimit / 3) * 4;
export const screenshotTypes = ['image/png', 'image/jpeg'];

export const isScreenshot = file => screenshotTypes.includes(file.type);

const encoder = new TextEncoder();
const textExtensions = /\.(?:txt|md|markdown|csv|tsv|json|ya?ml|xml|log|html|css|js|py|toml)$/i;

export function cloudFileError(files, { textOnly = false } = {}) {
  const screenshots = files.filter(isScreenshot);
  if (textOnly && screenshots.length) return 'Choose plain text files for Codex.';
  if (screenshots.length > 1) return 'Attach one screenshot per message.';
  if (files.length - screenshots.length > cloudFileLimit) return textOnly ? 'Attach up to four text files for Codex.' : 'Attach up to four text files for Akamai.';
  let bytes = 0;
  for (const file of files) {
    const nameBytes = encoder.encode(file.name).length;
    if (!nameBytes || nameBytes > 160 || /[\u0000-\u001f\u007f]/.test(file.name)) return 'An attachment has an invalid file name.';
    if (isScreenshot(file)) {
      if (!file.size || file.size > screenshotInputLimit) return 'Choose a PNG or JPEG screenshot up to 20 MB.';
      continue;
    }
    if (file.type.startsWith('image/') ||
        (!file.type.startsWith('text/') && file.type !== 'application/json' && !textExtensions.test(file.name))) {
      return textOnly ? 'Choose plain text files for Codex.' : 'Choose a PNG or JPEG screenshot, or a plain text file.';
    }
    bytes += file.size + nameBytes;
  }
  if (bytes > cloudFileByteLimit) return `${textOnly ? 'Codex' : 'Akamai'} attachments can total up to 8 KB, including file names.`;
  return '';
}

export async function readCloudFiles(files) {
  const problem = cloudFileError(files);
  if (problem) throw new Error(problem);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  return Promise.all(files.filter(file => !isScreenshot(file)).map(async file => {
    let text;
    try {
      text = decoder.decode(await file.arrayBuffer());
    } catch {
      throw new Error(`Could not read ${file.name} as UTF-8 text.`);
    }
    if (!text.trim() || text.includes('\0')) throw new Error(`${file.name} must contain nonempty plain text.`);
    return { name: file.name, text };
  }));
}

export async function readScreenshot(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('Could not read the screenshot. Choose a valid PNG or JPEG.');
  }
  const canvas = document.createElement('canvas');
  try {
    const scale = Math.min(1, screenshotEdgeLimit / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } finally {
    bitmap.close();
  }
  let data = canvas.toDataURL('image/png');
  if (data.length > Math.floor(screenshotByteLimit / 3) * 4) data = canvas.toDataURL('image/jpeg', 0.84);
  const [, mediaType, base64] = /^data:(image\/(?:png|jpeg));base64,(.+)$/.exec(data) || [];
  if (!base64 || (base64.length / 4) * 3 - (base64.endsWith('==') ? 2 : Number(base64.endsWith('='))) > screenshotByteLimit) {
    throw new Error('This screenshot is too large. Crop it and try again.');
  }
  return { name: file.name, mediaType, base64 };
}
