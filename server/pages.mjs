import { randomUUID } from 'node:crypto';
import { chmod, link, mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function writePage(root, runId, html) {
  // The run ID comes from the database. It also makes a second click return the same page.
  const directory = join(root, runId);
  await mkdir(directory, { recursive: true, mode: 0o750 });
  await chmod(directory, 0o750);
  // Staging in the configured parent inherits the preview server's reader group on Linux.
  const temporary = join(root, '.' + randomUUID());
  await writeFile(temporary, html, { flag: 'wx', mode: 0o600 });
  try {
    await chmod(temporary, 0o640);
    try {
      await link(temporary, join(directory, 'index.html'));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  } finally {
    await unlink(temporary);
  }
}
