import path from 'node:path';

function cleanPart(input: string): string {
  const trimmed = input.trim();
  const replaced = trimmed.replace(/[^A-Za-z0-9._-]+/g, '-');
  return replaced.replace(/^[-.]+|[-.]+$/g, '');
}

export function artifactFileName(
  appName: string,
  versionName: string,
  versionCode: string,
  artifact: 'apk' | 'aab'
): string {
  const cleanedAppName = cleanPart(appName);
  const base = cleanedAppName.length > 0 ? cleanedAppName : 'game';

  let result = base;

  const cleanedVersionName = cleanPart(versionName);
  if (cleanedVersionName.length > 0) {
    result += `-v${cleanedVersionName}`;
  }

  const cleanedVersionCode = cleanPart(versionCode);
  if (cleanedVersionCode.length > 0) {
    result += `-b${cleanedVersionCode}`;
  }

  return `${result}.${artifact}`;
}

export function resolveOutputDir(root: string, dir: string): string | null {
  const trimmed = dir.trim();

  if (trimmed.length === 0) {
    return path.join(root, 'build');
  }

  if (trimmed.includes('\0')) {
    return null;
  }

  if (path.isAbsolute(trimmed)) {
    return path.resolve(trimmed);
  }

  const segments = trimmed.split(/[\\/]/);
  for (const segment of segments) {
    if (segment === '..') {
      return null;
    }
  }

  return path.join(root, trimmed);
}
