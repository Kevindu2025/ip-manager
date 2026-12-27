import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { AppError } from '../middleware/errorHandler';

const APP_ROOT = path.resolve(__dirname, '..', '..', '..');

export interface ReleaseAsset {
  name: string;
  size: number;
  url: string;
  digest: string | null;
}

export interface LatestRelease {
  tag: string;
  version: string;
  name: string;
  notes: string;
  publishedAt: string;
  prerelease: boolean;
  htmlUrl: string;
  assets: ReleaseAsset[];
  /** Asset the in-app updater would download, resolved from the asset list. */
  updateAsset: ReleaseAsset | null;
}

export interface UpdateCheckResult {
  repo: string;
  currentVersion: string;
  latest: LatestRelease | null;
  hasUpdate: boolean;
  updateAvailable: ReleaseAsset | null;
  checkedAt: string;
  error: string | null;
  channel: 'stable' | 'prerelease';
}

interface GitHubReleaseJson {
  tag_name?: string;
  name?: string;
  body?: string;
  published_at?: string;
  prerelease?: boolean;
  draft?: boolean;
  html_url?: string;
  assets?: Array<{ name?: string; size?: number; browser_download_url?: string; digest?: string }>;
}

export const RELEASE_REPO = process.env.UPDATE_GITHUB_REPO || 'Kevindu2025/ip-manager';
export const CHECK_INTERVAL_HOURS = Math.max(1, Number(process.env.UPDATE_CHECK_INTERVAL_HOURS) || 6);
export const UPDATE_CHANNEL: 'stable' | 'prerelease' =
  (process.env.UPDATE_CHANNEL || 'stable').toLowerCase() === 'prerelease' ? 'prerelease' : 'stable';
/** Signed system-update package published as a release asset. */
const UPDATE_ASSET_RE = /^ip-manager-update-.*\.tgz$/i;
const API_TIMEOUT_MS = 15000;

const state: {
  checkedAt: string | null;
  latest: LatestRelease | null;
  error: string | null;
  etag: string | null;
  rawVersion: string | null;
} = { checkedAt: null, latest: null, error: null, etag: null, rawVersion: null };

let inFlight: Promise<UpdateCheckResult> | null = null;
let timer: NodeJS.Timeout | null = null;

export function currentVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf-8'));
    return String(pkg.version || '0.0.0');
  } catch {
    return '0.0.0';
  }
}

/** Numeric, prerelease-aware comparison of dotted versions. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core, pre] = v.replace(/^v/i, '').split('-');
    return {
      nums: core.split('.').map((n) => Number.parseInt(n, 10) || 0),
      pre: pre || '',
    };
  };
  const left = parse(a);
  const right = parse(b);
  const len = Math.max(left.nums.length, right.nums.length);
  for (let i = 0; i < len; i++) {
    const diff = (left.nums[i] || 0) - (right.nums[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  if (left.pre === right.pre) return 0;
  if (!left.pre) return 1;
  if (!right.pre) return -1;
  return left.pre > right.pre ? 1 : -1;
}

function githubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': 'ip-manager-updater',
    Accept: 'application/vnd.github+json',
  };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  if (state.etag) headers['If-None-Match'] = state.etag;
  return headers;
}

function pickUpdateAsset(assets: ReleaseAsset[], version: string): ReleaseAsset | null {
  const signed = assets.filter((a) => UPDATE_ASSET_RE.test(a.name) && /signed/i.test(a.name));
  const preferred = signed.find((a) => a.name.includes(version)) || signed[0];
  if (preferred) return preferred;
  const anyTgz = assets.find((a) => UPDATE_ASSET_RE.test(a.name));
  return anyTgz || null;
}

function toRelease(json: GitHubReleaseJson): LatestRelease {
  const tag = String(json.tag_name || '');
  const version = tag.replace(/^v/i, '');
  const assets: ReleaseAsset[] = (json.assets || [])
    .filter((a) => a.name && a.browser_download_url)
    .map((a) => ({
      name: String(a.name),
      size: Number(a.size) || 0,
      url: String(a.browser_download_url),
      digest: a.digest ? String(a.digest) : null,
    }));
  return {
    tag,
    version,
    name: String(json.name || tag),
    notes: String(json.body || ''),
    publishedAt: String(json.published_at || ''),
    prerelease: !!json.prerelease,
    htmlUrl: String(json.html_url || ''),
    assets,
    updateAsset: pickUpdateAsset(assets, version),
  };
}

async function fetchReleases(force: boolean): Promise<LatestRelease | null> {
  const url = `https://api.github.com/repos/${RELEASE_REPO}/releases?per_page=10`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: githubHeaders(), signal: controller.signal });
    if (res.status === 304) return state.latest;
    if (res.status === 404) throw new AppError(502, 502, `GitHub 仓库不存在或不可访问: ${RELEASE_REPO}`);
    if (res.status === 403 || res.status === 429) {
      throw new AppError(502, 502, 'GitHub API 速率受限，请稍后再试或配置 GITHUB_TOKEN');
    }
    if (!res.ok) throw new AppError(502, 502, `GitHub API 返回 ${res.status}`);
    const etag = res.headers.get('etag');
    if (etag && !force) state.etag = etag;
    const list = (await res.json()) as GitHubReleaseJson[];
    const usable = list.filter((r) => !r.draft && (UPDATE_CHANNEL === 'prerelease' || !r.prerelease));
    if (usable.length === 0) return null;
    return toRelease(usable[0]);
  } finally {
    clearTimeout(timeout);
  }
}

/** Query GitHub for the newest release and compare it against the local version. */
export async function checkForUpdates(opts: { force?: boolean } = {}): Promise<UpdateCheckResult> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const version = currentVersion();
    try {
      const latest = await fetchReleases(!!opts.force);
      state.latest = latest;
      state.error = null;
      state.rawVersion = version;
      const hasUpdate = !!latest && compareVersions(latest.version, version) > 0;
      state.checkedAt = new Date().toISOString();
      return {
        repo: RELEASE_REPO,
        currentVersion: version,
        latest,
        hasUpdate,
        updateAvailable: hasUpdate ? latest.updateAsset : null,
        checkedAt: state.checkedAt,
        error: null,
        channel: UPDATE_CHANNEL,
      };
    } catch (err: unknown) {
      const message = (err as Error).message || '检查更新失败';
      state.error = message;
      state.checkedAt = new Date().toISOString();
      return {
        repo: RELEASE_REPO,
        currentVersion: version,
        latest: state.latest,
        hasUpdate: false,
        updateAvailable: null,
        checkedAt: state.checkedAt,
        error: message,
        channel: UPDATE_CHANNEL,
      };
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

/** Last known result without hitting the network (boot-time UI paint). */
export function lastCheck(): UpdateCheckResult {
  const version = currentVersion();
  const latest = state.latest;
  return {
    repo: RELEASE_REPO,
    currentVersion: version,
    latest,
    hasUpdate: !!latest && compareVersions(latest.version, version) > 0,
    updateAvailable: latest ? latest.updateAsset : null,
    checkedAt: state.checkedAt || '',
    error: state.error,
    channel: UPDATE_CHANNEL,
  };
}

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Download a release asset into `destDir`, verifying the size and the SHA-256
 * digest GitHub reports for it before anything touches the filesystem tree.
 */
export async function downloadReleaseAsset(asset: ReleaseAsset, destDir: string): Promise<string> {
  if (!/^https:\/\//i.test(asset.url)) throw new AppError(400, 400, '更新资源地址非法');
  fs.mkdirSync(destDir, { recursive: true });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5 * 60 * 1000);
  let buf: Buffer;
  try {
    const res = await fetch(asset.url, {
      headers: { 'User-Agent': 'ip-manager-updater', Accept: 'application/octet-stream' },
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!res.ok) throw new AppError(502, 502, `下载更新包失败: HTTP ${res.status}`);
    buf = Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(timeout);
  }

  if (asset.size && buf.length !== asset.size) {
    throw new AppError(400, 400, `更新包大小不匹配（期望 ${asset.size}，实际 ${buf.length}）`);
  }
  if (asset.digest && asset.digest.toLowerCase().startsWith('sha256:')) {
    const expected = asset.digest.slice('sha256:'.length).toLowerCase();
    if (sha256(buf) !== expected) {
      throw new AppError(400, 400, '更新包摘要校验失败（与 GitHub 发布的 SHA-256 不一致）');
    }
  }

  const safeName = asset.name.replace(/[^\w.+-]/g, '_');
  const target = path.join(destDir, safeName);
  fs.writeFileSync(target, buf);
  return target;
}

/** Periodic GitHub release polling; the first check runs immediately. */
export function startUpdateScheduler(): void {
  if (process.env.UPDATE_CHECK_ENABLED === 'false' || timer) return;
  const tick = () => {
    checkForUpdates()
      .then((r) => {
        if (r.error) console.warn(`⚠ 检查更新失败: ${r.error}`);
        else if (r.hasUpdate)
          console.log(`↑ 发现新版本 ${r.latest?.version}（当前 ${r.currentVersion}）：${r.latest?.htmlUrl}`);
        else console.log(`✓ 已是最新版本 ${r.currentVersion}`);
      })
      .catch(() => {
        /* already logged */
      });
  };
  tick();
  timer = setInterval(tick, CHECK_INTERVAL_HOURS * 3600 * 1000);
  if (typeof timer.unref === 'function') timer.unref();
}

export function stopUpdateScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
