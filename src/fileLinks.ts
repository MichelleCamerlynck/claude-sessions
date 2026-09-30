import * as os from 'os';
import * as path from 'path';

export interface FileRef {
  file: string;
  line?: number;
  column?: number;
}

export function parseFileRef(text: string): FileRef {
  const match = /^(.*?)(?::(\d+))?(?::(\d+))?$/.exec(text.replace(/[),.;:'"`\]]+$/, ''))!;
  return {
    file: match[1],
    line: match[2] ? Number(match[2]) : undefined,
    column: match[3] ? Number(match[3]) : undefined,
  };
}

export function resolveFileRef(text: string, cwd: string, isFile: (candidate: string) => boolean): FileRef | undefined {
  const ref = parseFileRef(text);
  if (!ref.file) return undefined;
  const expanded = ref.file.replace(/^~(?=\/)/, os.homedir());
  const absolute = path.isAbsolute(expanded) ? expanded : path.resolve(cwd, expanded);
  return isFile(absolute) ? { ...ref, file: absolute } : undefined;
}
