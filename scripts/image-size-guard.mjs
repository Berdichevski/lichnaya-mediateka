import { disableTypes } from 'image-size';
import { createRequire } from 'node:module';

// image-size has no published fix for CVE-2025-71329 / CVE-2025-71330.
// Disable affected parsers in both module variants before Vinext reads metadata.
// These image formats are not used by RenFlix or accepted as uploaded covers.
const blocked = ['icns', 'heif', 'jxl', 'jxl-stream'];
disableTypes(blocked);
createRequire(import.meta.url)('image-size').disableTypes(blocked);
