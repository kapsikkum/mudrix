// The build number Android and iOS put on a release: the same base as the old
// Tauri app (major*1e6 + minor*1e3 + patch) times ten, plus 9 for a stable build
// or the -next.N digit for a pre-release. 26.12.8 -> 260120089,
// 26.12.8-next.1 -> 260120081.
const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-next\.(\d+))?$/;

export interface BuildVersion {
  /** Release number without the pre-release suffix. */
  label: string;
  /** Version code shared by every platform. */
  build: number;
}

export function parseBuildVersion(version: string): BuildVersion | null {
  const match = VERSION_RE.exec(version);
  if (!match) return null;
  const [, major, minor, patch, next] = match;
  const base = Number(major) * 1_000_000 + Number(minor) * 1_000 + Number(patch);
  const digit = next ? Math.min(Number(next), 8) : 9;
  return { label: `${major}.${minor}.${patch}`, build: base * 10 + digit };
}

/** The version as people see it, with its build number: 26.12.8 (260120089). */
export function displayVersion(version: string): string {
  const parsed = parseBuildVersion(version);
  return parsed ? `${parsed.label} (${parsed.build})` : version;
}
