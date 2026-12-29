export const VIDEO_EXTENSIONS = [
  ".mp4", ".m4v", ".mov", ".mkv", ".webm", ".avi", ".wmv", ".flv",
  ".ts", ".m2ts", ".mpg", ".mpeg", ".rmvb", ".rm", ".3gp", ".ogv",
];

export const AUDIO_EXTENSIONS = [
  ".mp3", ".flac", ".m4a", ".m4b", ".aac", ".ogg", ".oga", ".opus",
  ".wav", ".wma", ".mka",
];

export function baseName(url: string): string {
  const parts = url.split("/").filter((part) => part.length > 0);
  return decodeURIComponent(parts[parts.length - 1] ?? "");
}

export function extName(filename: string): string {
  const dotIndex = filename.lastIndexOf(".");
  if (dotIndex === -1 || dotIndex === 0 || dotIndex === filename.length - 1) return "";
  return filename.substring(dotIndex).toLowerCase();
}

export function isPlayable(name: string): boolean {
  const ext = extName(name);
  return VIDEO_EXTENSIONS.includes(ext) || AUDIO_EXTENSIONS.includes(ext);
}

export function formatMtime(mtime: number): string {
  if (!mtime) return "";
  const date = new Date(mtime);
  const pad = (value: number, size = 2) => String(value).padStart(size, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatFileSize(size: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  if (!Number.isFinite(size) || size <= 0) return "0 B";
  const index = Math.min(units.length - 1, Math.floor(Math.log(size) / Math.log(1024)));
  const value = size / 1024 ** index;
  return index === 0 ? `${Math.round(value)} B` : `${value.toFixed(1)} ${units[index]}`;
}

export function decodeBase64(base64String: string): string {
  const binary = atob(base64String);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
