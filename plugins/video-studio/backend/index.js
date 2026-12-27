'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const multer = require('multer');

const PLUGIN_DIR = path.resolve(__dirname, '..');
const WS = process.env.VIDEO_WS_DIR || path.join(PLUGIN_DIR, 'workspace');
const IN_DIR = path.join(WS, 'in');
const OUT_DIR = path.join(WS, 'out');
const TMP_DIR = path.join(WS, 'tmp');
[IN_DIR, OUT_DIR, TMP_DIR].forEach((d) => fs.mkdirSync(d, { recursive: true }));

const MAX_UPLOAD = 4 * 1024 * 1024 * 1024; // 4GB
const MAX_JOB_MS = 60 * 60 * 1000; // 1h per job
const ALLOWED_EXT = [
  'mp4',
  'mkv',
  'webm',
  'avi',
  'mov',
  'm4v',
  'ts',
  'flv',
  'wmv',
  'mpg',
  'mpeg',
  '3gp',
  'gif',
  'mp3',
  'wav',
  'flac',
  'm4a',
  'ogg',
  'aac',
  'srt',
  'ass',
  'jpg',
  'jpeg',
  'png',
  'webp',
];

const OP_LABELS = {
  cut: '剪辑裁剪',
  crop: '画面裁剪',
  scale: '缩放',
  rotate: '旋转',
  snapshot: '抽帧',
  convert: '格式转换',
  'audio-add': '音频处理',
  'audio-extract': '提取音频',
  subtitle: '文字水印',
  'subtitle-srt': '字幕烧录',
  color: '颜色调整',
  gif: '制作GIF',
  concat: '视频拼接',
  render: '时间线合成',
  ai: 'AI增强',
};

// ---------------- tool detection ----------------
function findBin(name) {
  try {
    const r = spawnSync('which', [name], { encoding: 'utf-8' });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim().split('\n')[0];
  } catch {}
  return null;
}
const FFMPEG = findBin('ffmpeg');
const FFPROBE = findBin('ffprobe');

// ---------------- CJK font injection (drawtext 中文字体) ----------------
function escFilterToken(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'");
}
function findFontFile() {
  const cands = [];
  if (process.env.VIDEO_FONT_FILE) cands.push(process.env.VIDEO_FONT_FILE);
  cands.push(path.join(PLUGIN_DIR, 'assets', 'NotoSansCJKsc-Regular.otf'));
  cands.push('/usr/share/fonts/opentype/noto/NotoSansCJKsc-Regular.otf');
  cands.push('/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc');
  cands.push('/usr/share/fonts/truetype/wqy/wqy-microhei.ttc');
  cands.push('/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc');
  cands.push('/usr/share/fonts/truetype/arphic/uming.ttc');
  for (const c of cands) {
    try {
      if (c && fs.statSync(c).isFile()) return c;
    } catch {
      /* next */
    }
  }
  return null;
}
const FONT_FILE = findFontFile();
function drawtextFont() {
  return FONT_FILE ? 'fontfile=' + escFilterToken(FONT_FILE) : "font='Noto Sans CJK SC'";
}

let HW_INFO = null;
function detectHw() {
  try {
    const r = spawnSync(FFMPEG, ['-hide_banner', '-encoders'], { encoding: 'utf-8', timeout: 15000 });
    const out = r.stdout || '';
    let dri = null;
    try {
      dri = fs.readdirSync('/dev/dri').filter((x) => x.startsWith('render'));
    } catch {}
    HW_INFO = {
      qsv: /\bh264_qsv\b/.test(out),
      hevcQsv: /\bhevc_qsv\b/.test(out),
      nvenc: /\bh264_nvenc\b/.test(out),
      vaapi: /\bh264_vaapi\b/.test(out),
      amf: /\bh264_amf\b/.test(out),
      dri,
      nodeName: (() => {
        try {
          return require('os').hostname();
        } catch {
          return null;
        }
      })(),
    };
  } catch {
    HW_INFO = { qsv: false, avceQsv: false, nvenc: false, vaapi: false, amf: false, dri: null, nodeName: null };
  }
  return HW_INFO;
}
function hwInfo() {
  return HW_INFO || detectHw();
}

function hwEncodeArgs() {
  const hw = hwInfo();
  const dev = hw.dri && hw.dri[0] ? '/dev/dri/' + hw.dri[0] : null;
  if (hw.vaapi && dev) return { vaapi: true, dev, enc: ['-c:v', 'h264_vaapi', '-global_quality', '22'] };
  if (hw.qsv) return { enc: ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', '22'] };
  if (hw.nvenc) return { enc: ['-c:v', 'h264_nvenc', '-preset', 'p5', '-cq', '22'] };
  return null;
}

function ffmpegVersion() {
  if (!FFMPEG) return null;
  try {
    const r = spawnSync(FFMPEG, ['-version'], { encoding: 'utf-8', timeout: 10000 });
    const line = (r.stdout || '').split('\n')[0] || '';
    return line.replace(/^ffmpeg version /, '').replace(/ Copyright.*$/, '');
  } catch {
    return null;
  }
}

// ---------------- probe ----------------
function probeFile(file) {
  if (!FFPROBE) throw new Error('未检测到 ffprobe，请先安装 ffmpeg');
  const r = spawnSync(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], {
    encoding: 'utf-8',
    timeout: 30000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error('ffprobe 分析失败: ' + ((r.stderr || '').trim().slice(0, 500) || '未知错误'));
  let j;
  try {
    j = JSON.parse(r.stdout);
  } catch {
    throw new Error('ffprobe 输出解析失败');
  }
  const fmt = j.format || {};
  const vs = (j.streams || []).filter((s) => s.codec_type === 'video');
  const as = (j.streams || []).filter((s) => s.codec_type === 'audio');
  const v = vs[0] || {};
  const fpsOf = (s) => {
    const m = String(s.avg_frame_rate || s.r_frame_rate || '').split('/');
    if (m.length === 2 && +m[1] > 0) return Math.round((+m[0] / +m[1]) * 100) / 100;
    return null;
  };
  return {
    format: fmt.format_name || null,
    duration: fmt.duration ? parseFloat(fmt.duration) : null,
    size: fmt.size ? parseInt(fmt.size) : null,
    bitRate: fmt.bit_rate ? parseInt(fmt.bit_rate) : null,
    hasVideo: vs.length > 0,
    hasAudio: as.length > 0,
    video: v.codec_name
      ? {
          codec: v.codec_name,
          width: v.width,
          height: v.height,
          fps: fpsOf(v),
          profile: v.profile || null,
        }
      : null,
    audio: as.map((a) => ({
      codec: a.codec_name,
      channels: a.channels,
      sampleRate: a.sample_rate ? parseInt(a.sample_rate) : null,
    })),
  };
}

// ---------------- validation helpers ----------------
function numStr(v, min, max, label) {
  const n = parseFloat(v);
  if (!Number.isFinite(n)) throw new Error((label || '参数') + '必须是数字');
  if (n < min || n > max) throw new Error((label || '参数') + '超出范围 ' + min + ' ~ ' + max);
  return String(n);
}
function num(v, min, max, def) {
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}
const SIZE_RE = /^\d{1,4}(\.\d+)?%?$/;
const POS_RE = /^-?\d{1,5}(\.\d+)?%?$/;
const COLOR_RE =
  /^(white|black|red|yellow|green|blue|cyan|magenta|orange|gray|lime|silver|navy|teal|purple|maroon|olive|#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}))$/;
const PRESETS = ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'];

function rand() {
  return crypto.randomBytes(6).toString('hex');
}
function safeExt(name) {
  const e = path
    .extname(String(name || ''))
    .toLowerCase()
    .replace('.', '');
  return ALLOWED_EXT.includes(e) ? e : 'bin';
}
function inPath(id) {
  if (!/^[a-f0-9]{12}\.[\w.-]{1,80}$/.test(String(id))) throw new Error('非法文件 ID');
  const p = path.resolve(IN_DIR, id);
  if (!p.startsWith(IN_DIR + path.sep)) throw new Error('非法文件路径');
  if (!fs.existsSync(p)) throw new Error('输入文件不存在: ' + id);
  return p;
}
function outName(prefix, ext) {
  return prefix + '-' + rand() + '.' + ext;
}

const FORMATS = {
  mp4: { ext: 'mp4', v: ['-c:v', 'libx264', '-c:a', 'aac', '-movflags', '+faststart'] },
  mkv: { ext: 'mkv', v: ['-c:v', 'libx264', '-c:a', 'aac'] },
  webm: { ext: 'webm', v: ['-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '31', '-c:a', 'libopus'] },
  avi: { ext: 'avi', v: ['-c:v', 'mpeg4', '-q:v', '5', '-c:a', 'mp3'] },
  mov: { ext: 'mov', v: ['-c:v', 'libx264', '-c:a', 'aac'] },
  ts: { ext: 'ts', v: ['-c:v', 'libx264', '-c:a', 'aac'] },
  gif: { ext: 'gif', v: ['-vf', 'fps=15,scale=480:-1', '-loop', '0'] },
  mp3: { ext: 'mp3', v: ['-vn', '-c:a', 'libmp3lame', '-q:a', '4'] },
  wav: { ext: 'wav', v: ['-vn', '-c:a', 'pcm_s16le'] },
  flac: { ext: 'flac', v: ['-vn', '-c:a', 'flac'] },
  m4a: { ext: 'm4a', v: ['-vn', '-c:a', 'aac'] },
  ogg: { ext: 'ogg', v: ['-vn', '-c:a', 'libvorbis', '-q:a', '5'] },
};

// ---------------- op builders ----------------
// each returns { args, totalUs, output }
function opCut(p) {
  const input = inPath(p.input);
  const meta = probeFile(input);
  const dur = meta.duration || 0;
  const start = p.start != null && p.start !== '' ? numStr(p.start, 0, Math.max(0, dur), '开始时间(秒)') : '0';
  const len =
    p.duration != null && p.duration !== ''
      ? numStr(p.duration, 0.1, Math.max(0.1, dur - parseFloat(start) + 0.1), '时长(秒)')
      : String(Math.max(0.1, dur - parseFloat(start)));
  const out = outName('cut', meta.video ? 'mp4' : 'm4a');
  const args = [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-progress',
    'pipe:1',
    '-ss',
    String(start),
    '-i',
    input,
    '-t',
    String(len),
  ];
  if (p.fast === true) {
    args.push('-c', 'copy');
  } else if (meta.video) {
    args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-movflags', '+faststart');
  } else {
    args.push('-c:a', 'aac');
  }
  args.push(out);
  return { args, totalUs: parseFloat(len) * 1e6, output: out };
}

function opCrop(p) {
  const input = inPath(p.input);
  const meta = probeFile(input);
  if (!meta.video) throw new Error('文件没有视频流');
  const w = String(p.w || ''),
    h = String(p.h || '');
  if (!SIZE_RE.test(w) || !SIZE_RE.test(h)) throw new Error('裁剪宽高必须为数字或百分比');
  const x = String(p.x != null && p.x !== '' ? p.x : 0);
  const y = String(p.y != null && p.y !== '' ? p.y : 0);
  if (!POS_RE.test(x) || !POS_RE.test(y)) throw new Error('裁剪偏移必须为数字或百分比');
  const out = outName('crop', 'mp4');
  const args = [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-progress',
    'pipe:1',
    '-i',
    input,
    '-vf',
    `crop=${w}:${h}:${x}:${y}`,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-c:a',
    'aac',
    '-movflags',
    '+faststart',
    out,
  ];
  return { args, totalUs: (meta.duration || 0) * 1e6, output: out };
}

function opScale(p) {
  const input = inPath(p.input);
  const meta = probeFile(input);
  if (!meta.video) throw new Error('文件没有视频流');
  const w = String(p.width != null && p.width !== '' ? p.width : '-1');
  const h = String(p.height != null && p.height !== '' ? p.height : '-1');
  if (!/^-?\d{1,5}$/.test(w) || !/^-?\d{1,5}$/.test(h)) throw new Error('缩放尺寸必须为整数');
  const out = outName('scale', 'mp4');
  const args = [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-progress',
    'pipe:1',
    '-i',
    input,
    '-vf',
    `scale=${w}:${h}${p.forceAspect ? '' : ''}`,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-c:a',
    'aac',
    '-movflags',
    '+faststart',
    out,
  ];
  return { args, totalUs: (meta.duration || 0) * 1e6, output: out };
}

function opRotate(p) {
  const input = inPath(p.input);
  const meta = probeFile(input);
  if (!meta.video) throw new Error('文件没有视频流');
  const a = parseInt(p.angle, 10);
  const vf = a === 90 ? 'transpose=1' : a === 180 ? 'vflip,hflip' : a === 270 ? 'transpose=2' : '';
  if (!vf) throw new Error('角度必须为 90 / 180 / 270');
  const out = outName('rotate', 'mp4');
  const args = [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-progress',
    'pipe:1',
    '-i',
    input,
    '-vf',
    vf,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-c:a',
    'aac',
    '-movflags',
    '+faststart',
    out,
  ];
  return { args, totalUs: (meta.duration || 0) * 1e6, output: out };
}

function opConvert(p) {
  const input = inPath(p.input);
  const fmt = String(p.format || 'mp4').toLowerCase();
  const f = FORMATS[fmt];
  if (!f) throw new Error('不支持的输出格式: ' + fmt);
  const out = outName('conv', f.ext);
  const args = ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', '-i', input];
  const meta = probeFile(input);
  const totalUs = (meta.duration || 0) * 1e6;
  if (fmt === 'gif') {
    const w = p.width != null && p.width !== '' ? parseInt(p.width, 10) : 480;
    const fps = p.fps != null && p.fps !== '' ? parseInt(p.fps, 10) : 15;
    args.push('-vf', `fps=${fps},scale=${w}:-1`, '-loop', '0');
    args.push(out);
    return { args, totalUs, output: out };
  }
  if (f.v.includes('-vn')) {
    args.push('-vn');
    for (const a of f.v) args.push(a);
    args.push(out);
    return { args, totalUs, output: out };
  }
  const crf = num(p.crf, 0, 51, 23);
  const preset = PRESETS.includes(String(p.preset)) ? String(p.preset) : 'veryfast';
  const vcodec = String(p.vcodec || 'auto');
  const acodec = f.v.includes('-c:a') ? f.v[f.v.indexOf('-c:a') + 1] : 'aac';
  if (p.audio === 'none') args.push('-an');
  if (fmt === 'webm') {
    args.push('-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', String(crf));
  } else if (vcodec === 'copy') {
    args.push('-c:v', 'copy');
  } else if (vcodec === 'mpeg4') {
    args.push('-c:v', 'mpeg4', '-q:v', String(num(p.quality, 1, 31, 5)));
  } else {
    args.push('-c:v', 'libx264', '-preset', preset, '-crf', String(crf));
  }
  if (p.audio !== 'none') args.push('-c:a', acodec);
  if (fmt === 'mp4' || fmt === 'mov') args.push('-movflags', '+faststart');
  args.push(out);
  return { args, totalUs, output: out };
}

function opAudioAdd(p) {
  const input = inPath(p.input);
  const meta = probeFile(input);
  const mode = String(p.mode || 'replace');
  if (!['replace', 'mix', 'mute'].includes(mode)) throw new Error('无效的音频模式');
  const out = outName('audio', 'mp4');
  const args = ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', '-i', input];
  if (mode === 'mute') {
    args.push('-an');
  } else {
    const audioFile = inPath(p.audio);
    args.push('-i', audioFile);
    if (mode === 'replace') {
      args.push('-map', '0:v', '-map', '1:a', '-c:v', 'copy');
    } else {
      const vol0 = num(p.volumeVideo, 0, 2, 1);
      const vol1 = num(p.volumeAudio, 0, 2, 1);
      const hasAV = meta.hasAudio;
      const fc = hasAV
        ? `[0:a]volume=${vol0}[a0];[1:a]volume=${vol1}[a1];[a0][a1]amix=inputs=2:duration=first:dropout_transition=0[mix]`
        : `[1:a]volume=${vol1}[mix]`;
      args.push('-filter_complex', fc, '-map', '0:v', '-map', '[mix]', '-c:v', 'copy');
    }
    args.push('-c:a', 'aac', '-shortest');
  }
  args.push('-movflags', '+faststart', out);
  return { args, totalUs: (meta.duration || 0) * 1e6, output: out };
}

function opAudioExtract(p) {
  const input = inPath(p.input);
  const fmt = String(p.format || 'mp3');
  const f = FORMATS[fmt];
  if (!f || !f.v.includes('-vn')) throw new Error('仅支持输出 mp3 / wav / flac / m4a / ogg');
  const out = outName('audio', f.ext);
  const args = ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', '-i', input, '-vn'];
  for (const a of f.v) args.push(a);
  args.push(out);
  const meta = probeFile(input);
  return { args, totalUs: (meta.duration || 0) * 1e6, output: out };
}

function opSubtitle(p) {
  const input = inPath(p.input);
  const meta = probeFile(input);
  if (!meta.video) throw new Error('文件没有视频流');
  const text = String(p.text || '')
    .replace(/\r/g, '')
    .slice(0, 500);
  if (!text.trim()) throw new Error('请输入文字内容');
  const tf = path.join(TMP_DIR, 'txt-' + rand() + '.txt');
  fs.writeFileSync(tf, text, 'utf-8');
  const fontsize = num(p.fontSize, 8, 200, 36);
  let color = String(p.color || 'white');
  if (!COLOR_RE.test(color)) color = 'white';
  let x = String(p.x != null && p.x !== '' ? p.x : '10');
  let y = String(p.y != null && p.y !== '' ? p.y : '10');
  if (!/^-?\d{1,5}(\.\d+)?$/.test(x)) x = '10';
  if (!/^-?\d{1,5}(\.\d+)?$/.test(y)) y = '10';
  const alpha = num(p.alpha, 0, 1, 1);
  const start =
    p.start != null && p.start !== '' ? numStr(p.start, 0, Math.max(0, meta.duration || 0), '开始时间(秒)') : '0';
  const end = p.end != null && p.end !== '' ? numStr(p.end, 0, Math.max(0, meta.duration || 0), '结束时间(秒)') : null;
  let draw = `drawtext=${drawtextFont()}:textfile=${tf}:fontsize=${fontsize}:fontcolor=${color}:x=${x}:y=${y}:alpha=${alpha}`;
  if (end !== null && parseFloat(end) > parseFloat(start)) {
    draw += `:enable=between(t\\,${start}\\,${end})`;
  }
  const out = outName('text', 'mp4');
  const args = [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-progress',
    'pipe:1',
    '-i',
    input,
    '-vf',
    draw,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-c:a',
    'aac',
    '-movflags',
    '+faststart',
    out,
  ];
  return { args, totalUs: (meta.duration || 0) * 1e6, output: out };
}

function opSubtitleSrt(p) {
  const input = inPath(p.input);
  const meta = probeFile(input);
  if (!meta.video) throw new Error('文件没有视频流');
  const srtPath = inPath(p.srt);
  if (!/\.(srt|ass)$/i.test(srtPath)) throw new Error('仅支持 SRT / ASS 字幕');
  const esc = srtPath.replace(/([:\\'])/g, '\\$1');
  const out = outName('sub', 'mp4');
  const args = [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-progress',
    'pipe:1',
    '-i',
    input,
    '-vf',
    `subtitles=filename=${esc}`,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-c:a',
    'aac',
    '-movflags',
    '+faststart',
    out,
  ];
  return { args, totalUs: (meta.duration || 0) * 1e6, output: out };
}

function opColor(p) {
  const input = inPath(p.input);
  const meta = probeFile(input);
  if (!meta.video) throw new Error('文件没有视频流');
  const filters = [];
  const eq = [];
  const brightness = num(p.brightness, -1, 1, null);
  if (brightness !== null && brightness !== 0) eq.push('brightness=' + brightness.toFixed(3));
  const contrast = num(p.contrast, 0.01, 2, null);
  if (contrast !== null && contrast !== 1) eq.push('contrast=' + contrast.toFixed(3));
  const saturation = num(p.saturation, 0, 3, null);
  if (saturation !== null && saturation !== 1) eq.push('saturation=' + saturation.toFixed(3));
  const gamma = num(p.gamma, 0.1, 5, null);
  if (gamma !== null && gamma !== 1) eq.push('gamma=' + gamma.toFixed(3));
  if (eq.length) filters.push('eq=' + eq.join(':'));
  const hue = num(p.hue, -180, 180, null);
  if (hue !== null && hue !== 0) filters.push('hue=h=' + hue.toFixed(1));
  if (p.grayscale === true || p.grayscale === 'true') filters.push('hue=s=0');
  if (p.invert === true || p.invert === 'true') filters.push('negate');
  const rs = num(p.rs, -1, 1, null),
    gs = num(p.gs, -1, 1, null),
    bs = num(p.bs, -1, 1, null);
  if ((rs !== null && rs !== 0) || (gs !== null && gs !== 0) || (bs !== null && bs !== 0)) {
    filters.push(`colorbalance=rs=${(rs || 0).toFixed(3)}:gs=${(gs || 0).toFixed(3)}:bs=${(bs || 0).toFixed(3)}`);
  }
  if (!filters.length) throw new Error('请至少设置一个颜色参数');
  const out = outName('color', 'mp4');
  const args = [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-progress',
    'pipe:1',
    '-i',
    input,
    '-vf',
    filters.join(','),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-c:a',
    'aac',
    '-movflags',
    '+faststart',
    out,
  ];
  return { args, totalUs: (meta.duration || 0) * 1e6, output: out };
}

function opGif(p) {
  const input = inPath(p.input);
  const meta = probeFile(input);
  if (!meta.video) throw new Error('文件没有视频流');
  const dur = meta.duration || 0;
  const start = p.start != null && p.start !== '' ? numStr(p.start, 0, Math.max(0, dur), '开始时间(秒)') : '0';
  const len =
    p.duration != null && p.duration !== ''
      ? numStr(p.duration, 0.1, Math.max(0.1, dur - parseFloat(start) + 0.1), '时长(秒)')
      : String(Math.max(0.1, dur - parseFloat(start)));
  const w = num(p.width, 16, 1920, 480);
  const fps = num(p.fps, 1, 30, 15);
  const out = outName('gif', 'gif');
  const transparency = /^#?[0-9a-fA-F]{6}$/.test(String(p.transparency || ''))
    ? String(p.transparency).replace('#', '')
    : '';
  const sim = p.similarity != null ? num(p.similarity, 0, 0.5, 0.05) : 0.05;
  const vf = transparency
    ? `fps=${fps},scale=${w}:-1:flags=lanczos,colorkey=0x${transparency}:${sim.toFixed(3)}:0.0,split[s0][s1];[s0]palettegen=stats_mode=diff:reserve_transparent=1[p];[s1][p]paletteuse=dither=bayer:bayer_scale=5`
    : `fps=${fps},scale=${w}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=5`;
  const args = [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-progress',
    'pipe:1',
    '-ss',
    String(start),
    '-i',
    input,
    '-t',
    String(len),
    '-vf',
    vf,
    '-loop',
    '0',
    out,
  ];
  return { args, totalUs: parseFloat(len) * 1e6, output: out };
}

// ---------------- timeline render (NLE) ----------------
function numOr(v, min, max, def) {
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}
function fxChain(fx, W, H) {
  fx = fx || {};
  const parts = [];
  const eq = [];
  const brightness = numOr(fx.brightness, -1, 1, 0);
  if (brightness !== 0) eq.push('brightness=' + brightness.toFixed(3));
  const contrast = numOr(fx.contrast, 0.01, 2, 1);
  if (contrast !== 1) eq.push('contrast=' + contrast.toFixed(3));
  const saturation = numOr(fx.saturation, 0, 3, 1);
  if (saturation !== 1) eq.push('saturation=' + saturation.toFixed(3));
  const gamma = numOr(fx.gamma, 0.1, 5, 1);
  if (gamma !== 1) eq.push('gamma=' + gamma.toFixed(3));
  if (eq.length) parts.push('eq=' + eq.join(':'));
  const hue = numOr(fx.hue, -180, 180, 0);
  if (hue !== 0) parts.push('hue=h=' + hue.toFixed(1));
  if (fx.grayscale) parts.push('hue=s=0');
  if (fx.invert) parts.push('negate');
  const rs = numOr(fx.rs, -1, 1, 0),
    gs = numOr(fx.gs, -1, 1, 0),
    bs = numOr(fx.bs, -1, 1, 0);
  if (rs !== 0 || gs !== 0 || bs !== 0) {
    parts.push(`colorbalance=rs=${rs.toFixed(3)}:gs=${gs.toFixed(3)}:bs=${bs.toFixed(3)}`);
  }
  return parts.join(',');
}
const TEXT_COLORS = new Set([
  'white',
  'black',
  'red',
  'yellow',
  'green',
  'blue',
  'cyan',
  'magenta',
  'orange',
  'gray',
  'lime',
  'silver',
  'navy',
  'teal',
  'purple',
  'maroon',
  'olive',
]);
function safeColor(c) {
  c = String(c || 'white');
  if (/^#[0-9a-fA-F]{6}$/.test(c)) return c.slice(1);
  if (/^[0-9a-fA-F]{6}$/.test(c)) return c;
  return TEXT_COLORS.has(c) ? c : 'white';
}

function opRender(p) {
  const tl = p.timeline;
  if (!tl || !Array.isArray(tl.video)) throw new Error('缺少时间线数据');
  const fmt = String(p.format || 'mp4');
  if (!['mp4', 'mkv', 'webm', 'mov'].includes(fmt)) throw new Error('渲染输出仅支持 mp4 / mkv / webm / mov');
  const W = numOr(tl.width, 16, 4096, 1280);
  const H = numOr(tl.height, 16, 4096, 720);
  const fps = numOr(tl.fps, 1, 60, 30);

  const vsegs = (tl.video || [])
    .slice(0, 50)
    .map((v, i) => ({
      file: inPath(v.file),
      start: numOr(v.start, 0, 1e6, 0),
      from: numOr(v.trimFrom, 0, 1e6, 0),
      to: numOr(v.trimTo, 0, 1e6, 0.1),
      volume: numOr(v.volume, 0, 2, 1),
      track: numOr(v.track, 0, 64, 0),
      fx: v.fx || {},
    }))
    .filter((v) => v.to > v.from + 0.02)
    .sort((a, b) => a.start - b.start);

  const asegs = (tl.audio || [])
    .slice(0, 50)
    .map((a) => ({
      file: inPath(a.file),
      start: numOr(a.start, 0, 1e6, 0),
      from: numOr(a.trimFrom, 0, 1e6, 0),
      to: numOr(a.trimTo, 0, 1e6, 0.1),
      volume: numOr(a.volume, 0, 2, 1),
    }))
    .filter((a) => a.to > a.from + 0.02)
    .sort((a, b) => a.start - b.start);

  const tsegs = (tl.text || [])
    .slice(0, 100)
    .map((t) => ({
      text: String(t.text || '').slice(0, 200),
      start: numOr(t.start, 0, 1e6, 0),
      end: numOr(t.end, 0, 1e6, 1e6),
      x: numOr(t.x, 0, 99999, 20),
      y: numOr(t.y, 0, 99999, 20),
      size: numOr(t.fontSize, 8, 300, 36),
      color: safeColor(t.color),
      alpha: numOr(t.alpha, 0, 1, 1),
    }))
    .filter((t) => t.text && t.end > t.start);

  if (!vsegs.length && !asegs.length) throw new Error('时间线为空');
  const maxEnd = Math.max(
    ...vsegs.map((v) => v.start + (v.to - v.from)),
    ...asegs.map((a) => a.start + (a.to - a.from)),
    ...tsegs.map((t) => t.end),
    0.1,
  );
  const T = Math.min(maxEnd, 3600);
  const hasVideo = vsegs.length > 0;
  const hasAudio = asegs.length > 0 || vsegs.some((v) => true);

  // ---------- build inputs ----------
  const inputFiles = [];
  const inputIndex = new Map();
  const addInput = (f) => {
    if (!inputIndex.has(f)) {
      inputIndex.set(f, inputFiles.length);
      inputFiles.push(f);
    }
    return inputIndex.get(f);
  };
  vsegs.forEach((v) => addInput(v.file));
  asegs.forEach((a) => addInput(a.file));

  // ---------- video chain ----------
  const probeCache = new Map();
  const probeOf = (f) => {
    if (!probeCache.has(f)) probeCache.set(f, probeFile(f));
    return probeCache.get(f);
  };
  const fc = [];

  const geomOf = (v) => {
    const gfx = v.fx || {};
    const pm = probeOf(v.file);
    const aspect =
      pm.video && pm.video.width && pm.video.height && pm.video.height > 0 ? pm.video.width / pm.video.height : W / H;
    const zoom = num(gfx.zoom, 0.1, 8, 1);
    const posX = num(gfx.posX, -100, 100, 0);
    const posY = num(gfx.posY, -100, 100, 0);
    let cw = W,
      ch = W / aspect;
    if (ch > H) {
      ch = H;
      cw = H * aspect;
    }
    const w2 = Math.max(2, Math.round(cw * zoom) & ~1);
    const h2 = Math.max(2, Math.round(ch * zoom) & ~1);
    let ox = Math.round((W - w2) / 2 + (posX / 100) * W);
    let oy = Math.round((H - h2) / 2 + (posY / 100) * H);
    return {
      w2,
      h2,
      ox: Math.min(Math.max(ox, 0), Math.max(0, W - w2)),
      oy: Math.min(Math.max(oy, 0), Math.max(0, H - h2)),
    };
  };

  // ---- background track 0: concat with gaps, content padded/cropped to canvas ----
  const baseSegs = vsegs.filter((v) => v.track === 0).sort((a, b) => a.start - b.start);
  const vSegs = [];
  let cursor = 0;
  for (let i = 0; i < baseSegs.length; i++) {
    const v = baseSegs[i];
    const following = i + 1 < baseSegs.length ? baseSegs[i + 1].start : Infinity;
    const from = v.from,
      to = Math.min(v.to, v.from + Math.max(0, Math.min(v.to - v.from, following - v.start)));
    if (to - from <= 0.02) continue;
    if (v.start > cursor + 0.03) vSegs.push({ gap: v.start - cursor });
    vSegs.push({ v: { file: v.file, from, to, fx: v.fx } });
    cursor = Math.max(cursor, v.start) + (to - from);
  }
  if (hasVideo && cursor < T - 0.03) vSegs.push({ gap: T - cursor });

  baseSegs.forEach((v, i) => {
    const g = geomOf(v);
    const idx = inputIndex.get(v.file);
    let f = `[${idx}:v]trim=start=${v.from.toFixed(3)}:end=${v.to.toFixed(3)},setpts=PTS-STARTPTS,scale=${g.w2}:${g.h2},setsar=1`;
    if (g.w2 <= W && g.h2 <= H) {
      f += `,pad=${W}:${H}:${g.ox}:${g.oy}:black`;
    } else {
      const gfx = v.fx || {};
      const cx = Math.min(
        Math.max(Math.round((g.w2 - W) / 2 + (num(gfx.posX, -100, 100, 0) / 100) * W) & ~1, 0),
        Math.max(0, g.w2 - W),
      );
      const cy = Math.min(
        Math.max(Math.round((g.h2 - H) / 2 + (num(gfx.posY, -100, 100, 0) / 100) * H) & ~1, 0),
        Math.max(0, g.h2 - H),
      );
      f += `,crop=${W}:${H}:${cx}:${cy}`;
    }
    const fx = fxChain(v.fx, W, H);
    if (fx) f += ',' + fx;
    fc.push(f + `[v${i}]`);
  });
  vSegs.forEach((s, i) => {
    if (s.gap) fc.push(`color=c=black:s=${W}x${H}:r=${fps}:d=${s.gap.toFixed(3)},setpts=PTS-STARTPTS[g${i}]`);
  });
  let vOut = '';
  if (hasVideo && vSegs.length) {
    let vi = 0;
    const vlist = vSegs.map((s, i) => (s.gap ? `[g${i}]` : `[v${vi++}]`)).join('');
    fc.push(`${vlist}concat=n=${vSegs.length}:v=1:a=0[vcat]`);
    vOut = 'vcat';
  }

  // ---- overlay tracks (1+): each segment scaled to its box, composited over base ----
  const overlaySegs = vsegs.filter((v) => v.track > 0).sort((a, b) => a.track - b.track || a.start - b.start);
  let ovI = 0;
  overlaySegs.forEach((v) => {
    const g = geomOf(v);
    const idx = inputIndex.get(v.file);
    const s = v.start,
      d = Math.max(0.02, v.to - v.from);
    let f = `[${idx}:v]trim=start=${v.from.toFixed(3)}:end=${v.to.toFixed(3)},setpts=PTS-STARTPTS+${s.toFixed(3)}/TB,scale=${g.w2}:${g.h2},setsar=1`;
    const fx = fxChain(v.fx, W, H);
    if (fx) f += ',' + fx;
    fc.push(f + `[ov${ovI}]`);
    if (!vOut) {
      fc.push(`color=c=black:s=${W}x${H}:r=${fps}:d=${T.toFixed(3)},setpts=PTS-STARTPTS[ovb${ovI}]`);
      vOut = `ovb${ovI}`;
    }
    const gfx = v.fx || {};
    const ox = Math.round((W - g.w2) / 2 + (num(gfx.posX, -100, 100, 0) / 100) * W);
    const oy = Math.round((H - g.h2) / 2 + (num(gfx.posY, -100, 100, 0) / 100) * H);
    fc.push(
      `[${vOut}][ov${ovI}]overlay=${ox}:${oy}:enable='between(t,${s.toFixed(3)},${(s + d).toFixed(3)})'[ovc${ovI}]`,
    );
    vOut = `ovc${ovI}`;
    ovI++;
  });

  if (vOut) {
    tsegs.forEach((t, i) => {
      const tf = path.join(TMP_DIR, 'txt-' + rand() + '.txt');
      fs.writeFileSync(tf, t.text, 'utf-8');
      const en = t.end >= T ? '' : `:enable=between(t\\,${t.start.toFixed(3)}\\,${t.end.toFixed(3)})`;
      fc.push(
        `[${vOut}]drawtext=${drawtextFont()}:textfile=${tf}:fontsize=${t.size}:fontcolor=${t.color}:x=${t.x}:y=${t.y}:alpha=${t.alpha}${en}[vt${i}]`,
      );
      vOut = `vt${i}`;
    });
  }

  // ---------- audio chain ----------
  // per-video-track audio (silence gaps), mixed across tracks
  let aOut = '';
  const aTracks = [...new Set(vsegs.map((v) => v.track))].sort((a, b) => a - b);
  const aLabels = [];
  aTracks.forEach((tk, ti) => {
    const segs = vsegs.filter((v) => v.track === tk).sort((a, b) => a.start - b.start);
    if (!segs.length) return;
    const aSegs = [];
    cursor = 0;
    for (const v of segs) {
      if (v.start > cursor + 0.03) aSegs.push({ gap: v.start - cursor });
      aSegs.push({ v });
      cursor = Math.max(cursor, v.start) + (v.to - v.from);
    }
    if (cursor < T - 0.03) aSegs.push({ gap: T - cursor });
    aSegs.forEach((s, i) => {
      if (s.gap) {
        fc.push(
          `anullsrc=r=44100:cl=stereo:d=${s.gap.toFixed(3)},aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,asetpts=PTS-STARTPTS[at${ti}_${i}]`,
        );
      } else {
        const idx = inputIndex.get(s.v.file);
        const hasA = !!(probeOf(s.v.file).audio || []).length;
        if (hasA) {
          fc.push(
            `[${idx}:a]atrim=start=${s.v.from.toFixed(3)}:end=${s.v.to.toFixed(3)},asetpts=PTS-STARTPTS,aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${s.v.volume.toFixed(3)}[at${ti}_${i}]`,
          );
        } else {
          fc.push(
            `anullsrc=r=44100:cl=stereo:d=${(s.v.to - s.v.from).toFixed(3)},aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,asetpts=PTS-STARTPTS[at${ti}_${i}]`,
          );
        }
      }
    });
    fc.push(`${aSegs.map((s, i) => `[at${ti}_${i}]`).join('')}concat=n=${aSegs.length}:v=0:a=1[acatT${ti}]`);
    aLabels.push(`[acatT${ti}]`);
  });
  if (aLabels.length > 1) {
    fc.push(`${aLabels.join('')}amix=inputs=${aLabels.length}:duration=longest:dropout_transition=0[amixV]`);
    aOut = '[amixV]';
  } else if (aLabels.length === 1) {
    aOut = aLabels[0];
  }
  // separate audio-track segments + gaps
  if (asegs.length) {
    const aSegs = [];
    cursor = 0;
    for (const a of asegs) {
      if (a.start > cursor + 0.03) aSegs.push({ gap: a.start - cursor });
      aSegs.push({ a });
      cursor = Math.max(cursor, a.start) + (a.to - a.from);
    }
    if (cursor < T - 0.03) aSegs.push({ gap: T - cursor });
    aSegs.forEach((s, i) => {
      if (s.gap) {
        fc.push(
          `anullsrc=r=44100:cl=stereo:d=${s.gap.toFixed(3)},aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,asetpts=PTS-STARTPTS[bt${i}]`,
        );
      } else {
        const idx = inputIndex.get(s.a.file);
        fc.push(
          `[${idx}:a]atrim=start=${s.a.from.toFixed(3)}:end=${s.a.to.toFixed(3)},asetpts=PTS-STARTPTS,aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${s.a.volume.toFixed(3)}[bt${i}]`,
        );
      }
    });
    fc.push(`${aSegs.map((s, i) => `[bt${i}]`).join('')}concat=n=${aSegs.length}:v=0:a=1[acatA]`);
    if (aOut) {
      fc.push(`${aOut}[acatA]amix=inputs=2:duration=longest:dropout_transition=0[aMix]`);
      aOut = '[aMix]';
    } else {
      aOut = '[acatA]';
    }
  }
  if (aOut) {
    fc.push(`${aOut}atrim=0:${T.toFixed(3)}[aout]`);
  }

  // ---------- assemble ----------
  const out = outName('render', fmt === 'webm' ? 'webm' : fmt === 'mkv' ? 'mkv' : fmt === 'mov' ? 'mov' : 'mp4');
  const hw = p.hw === false || p.hw === 'no' ? null : hwEncodeArgs();
  if (hw && hasVideo) {
    fc.push(`[${vOut}]format=nv12,hwupload[vhout]`);
    vOut = 'vhout';
  }
  const args = ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1'];
  if (hw && hw.vaapi) args.push('-vaapi_device', hw.dev);
  inputFiles.forEach((f) => args.push('-i', f));
  args.push('-filter_complex', fc.join(';'));
  args.push('-map', hasVideo ? `[${vOut}]` : '0:v:0');
  if (aOut) args.push('-map', '[aout]');
  else args.push('-an');
  if (fmt === 'webm') args.push('-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '30', '-c:a', 'libopus');
  else if (!hw) {
    args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac');
    if (fmt !== 'mkv') args.push('-movflags', '+faststart');
  } else {
    args.push(...hw.enc, '-c:a', 'aac');
    if (fmt !== 'mkv') args.push('-movflags', '+faststart');
  }
  args.push('-t', String(T.toFixed(3)), out);
  return { args, totalUs: T * 1e6, output: out, hwUsed: !!hw };
}

function opConcat(p) {
  const ids = Array.isArray(p.inputs) ? p.inputs.slice(0, 20) : [];
  if (ids.length < 2) throw new Error('至少选择 2 个视频');
  const files = ids.map(inPath);
  const ext = safeExt(files[0]);
  if (!['mp4', 'mkv', 'webm', 'avi', 'mov', 'ts'].includes(ext)) throw new Error('拼接仅支持视频文件');
  const list = path.join(TMP_DIR, 'concat-' + rand() + '.txt');
  fs.writeFileSync(list, files.map((f) => "file '" + f.replace(/'/g, "'\\''") + "'").join('\n'), 'utf-8');
  const out = outName('concat', ext);
  const args = [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-progress',
    'pipe:1',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    list,
    '-c',
    'copy',
    out,
  ];
  const total = files.reduce((s, f) => {
    try {
      return s + (probeFile(f).duration || 0);
    } catch {
      return s;
    }
  }, 0);
  return { args, totalUs: total * 1e6, output: out };
}

function opSnapshot(p) {
  const input = inPath(p.input);
  const meta = probeFile(input);
  if (!meta.video) throw new Error('文件没有视频流');
  const at = numStr(p.at != null && p.at !== '' ? p.at : 0, 0, Math.max(0, meta.duration || 0), '时间点(秒)');
  const fmt = String(p.format || 'jpg');
  if (!['jpg', 'png', 'webp'].includes(fmt)) throw new Error('仅支持 jpg / png / webp');
  const out = outName('shot', fmt);
  const args = [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-progress',
    'pipe:1',
    '-ss',
    String(at),
    '-i',
    input,
    '-frames:v',
    '1',
  ];
  if (p.width != null && p.width !== '') {
    const w = num(p.width, 16, 4096, 0);
    args.push('-vf', `scale=${w}:-1`);
  }
  args.push(out);
  return { args, totalUs: 30 * 1e6, output: out };
}

const OP_BUILDERS = {
  cut: opCut,
  crop: opCrop,
  scale: opScale,
  rotate: opRotate,
  convert: opConvert,
  'audio-add': opAudioAdd,
  'audio-extract': opAudioExtract,
  subtitle: opSubtitle,
  'subtitle-srt': opSubtitleSrt,
  color: opColor,
  gif: opGif,
  concat: opConcat,
  snapshot: opSnapshot,
  render: opRender,
};

// ---------------- task queue ----------------
const tasks = [];
const queue = [];
let runningJob = null;
let taskSeq = 0;

function findTask(id) {
  return tasks.find((t) => t.id === id);
}

function createTask(op, params) {
  const t = {
    id: 't' + Date.now().toString(36) + (taskSeq++).toString(36),
    op,
    label: OP_LABELS[op] || op,
    status: 'queued',
    progress: 0,
    params: params || {},
    input: params.input || (params.inputs ? params.inputs.join(',') : null),
    output: null,
    error: null,
    createdAt: Date.now(),
    startedAt: null,
    finishedAt: null,
  };
  tasks.unshift(t);
  queue.push(t);
  pump();
  return t;
}

function pump() {
  if (runningJob || !queue.length) return;
  const job = queue.shift();
  runningJob = job;
  job.status = 'running';
  job.startedAt = Date.now();
  runJob(job)
    .then((output) => {
      job.status = 'done';
      job.progress = 100;
      job.output = output;
    })
    .catch((err) => {
      job.status = 'failed';
      job.error = String(err.message || err).slice(0, 2000);
    })
    .finally(() => {
      job.finishedAt = Date.now();
      runningJob = null;
      pump();
    });
}

let hwUnavailable = false;

// ---------------- AI worker (remote 201 GPU node) ----------------
const AI_CFG = {
  host: process.env.VIDEO_AI_HOST || '192.168.31.201',
  user: process.env.VIDEO_AI_USER || 'admin1',
  pass: process.env.VIDEO_AI_PASS || null,
  key: process.env.VIDEO_AI_KEY || null, // path to private key on this host
  worker: '/opt/v2xtools/worker.sh',
};

function sshOpts() {
  const o = ['-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'ConnectTimeout=10'];
  if (AI_CFG.key) o.push('-i', AI_CFG.key);
  return o;
}

function aiSshExec(cmd, onOut, job) {
  return new Promise((resolve, reject) => {
    let proc;
    const target = `${AI_CFG.user}@${AI_CFG.host}`;
    if (AI_CFG.pass) {
      proc = spawn('sshpass', ['-p', AI_CFG.pass, ...sshOpts(), target, cmd], { stdio: ['ignore', 'pipe', 'pipe'] });
    } else {
      proc = spawn('ssh', [...sshOpts(), target, cmd], { stdio: ['ignore', 'pipe', 'pipe'] });
    }
    if (job) job._proc = proc;
    let err = '';
    proc.stdout.on('data', (d) => {
      const s = d.toString();
      if (onOut) onOut(s);
    });
    proc.stderr.on('data', (d) => {
      err += d.toString();
      if (err.length > 8000) err = err.slice(-8000);
    });
    proc.on('error', (e) => reject(new Error('SSH 失败: ' + e.message)));
    proc.on('close', (code) => {
      if (job) job._proc = null;
      if (code === 0) resolve('done');
      else reject(new Error('远程执行失败(code=' + code + '): ' + err.trim().slice(-500)));
    });
  });
}

function aiScpPut(local, remote) {
  return new Promise((resolve, reject) => {
    let proc;
    const src = `${AI_CFG.user}@${AI_CFG.host}:${remote}`;
    if (AI_CFG.pass) {
      proc = spawn('sshpass', ['-p', AI_CFG.pass, ...sshOpts(), 'scp', local, src], {
        stdio: ['ignore', 'ignore', 'pipe'],
      });
    } else {
      proc = spawn('scp', [...sshOpts(), local, src], { stdio: ['ignore', 'ignore', 'pipe'] });
    }
    let err = '';
    proc.stderr.on('data', (d) => {
      err += d.toString();
    });
    proc.on('error', (e) => reject(new Error('SCP 失败: ' + e.message)));
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error('上传失败: ' + err.trim().slice(-300)))));
  });
}

function aiScpGet(remote, local) {
  return new Promise((resolve, reject) => {
    let proc;
    const src = `${AI_CFG.user}@${AI_CFG.host}:${remote}`;
    if (AI_CFG.pass) {
      proc = spawn('sshpass', ['-p', AI_CFG.pass, ...sshOpts(), 'scp', src, local], {
        stdio: ['ignore', 'ignore', 'pipe'],
      });
    } else {
      proc = spawn('scp', [...sshOpts(), src, local], { stdio: ['ignore', 'ignore', 'pipe'] });
    }
    let err = '';
    proc.stderr.on('data', (d) => {
      err += d.toString();
    });
    proc.on('error', (e) => reject(new Error('SCP 失败: ' + e.message)));
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error('下载失败: ' + err.trim().slice(-300)))));
  });
}

async function runAiJob(job) {
  const p = job.params || {};
  const input = inPath(p.input);
  const mode = String(p.aiMode || 'both');
  if (!['esr', 'rife', 'both'].includes(mode)) throw new Error('无效的 AI 模式: ' + mode);
  const scale = num(p.scale, 2, 4, 2);
  const model = String(p.aiModel || 'anime');
  if (!['anime', 'general'].includes(model)) throw new Error('无效的模型: ' + model);

  const rid = 'job' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const rdir = '/tmp/v2x_' + rid;
  const rin = rdir + '/in.' + safeExt(p.input);
  const rout = rdir + '/out.mp4';

  const cmd =
    `mkdir -p ${rdir} && ` +
    (AI_CFG.pass ? `echo ${JSON.stringify(AI_CFG.pass)} | sudo -S chown admin1:admin1 ${rdir} 2>/dev/null; ` : '') +
    `echo STARTED && ` +
    `${AI_CFG.worker} ${JSON.stringify(rin)} ${JSON.stringify(rout)} ${mode} ${scale} ${model}`;

  await aiSshExec(`mkdir -p ${rdir} && chmod 777 ${rdir} 2>/dev/null; echo REMOTE_READY`, null, job);
  job.progress = 2;
  // 上传本地素材
  await aiScpPut(input, rin);
  job.progress = 5;
  // 执行 worker,解析 PROGRESS 行
  await aiSshExec(
    cmd,
    (chunk) => {
      const m = String(chunk).match(/PROGRESS (\d+)/);
      if (m) {
        const v = Math.min(99, +m[1]);
        if (v > job.progress) job.progress = v;
      }
    },
    job,
  );
  // 取回结果
  job.progress = 99;
  const out = outName('ai', 'mp4');
  const local = path.join(OUT_DIR, out);
  await aiScpGet(rout, local);
  // 清理远程
  try {
    await aiSshExec(`rm -rf ${rdir}`, null, job);
  } catch {}
  if (!fs.existsSync(local) || fs.statSync(local).size < 1024) throw new Error('AI 输出无效');
  return out;
}

async function runJob(job) {
  if (job.op === 'ai') return runAiJob(job);
  if (!FFMPEG) throw new Error('未检测到 ffmpeg，请先安装（apt install ffmpeg）');
  const builder = OP_BUILDERS[job.op];
  if (!builder) throw new Error('未知操作: ' + job.op);
  const redo = (hwOn) => {
    const plan = builder(hwOn ? job.params : { ...job.params, hw: false });
    return plan;
  };
  try {
    let plan = redo(true);
    if (plan.hwUsed && hwUnavailable) {
      plan = redo(false);
      if (plan.hwUsed) throw new Error('硬件编码不可用');
    }
    await runFfmpeg(job, plan.args, plan.totalUs);
    return plan.output;
  } catch (err) {
    if (job.op === 'render' && hwUnavailable === false) {
      const again = redo(false);
      if (again.hwUsed) throw err;
      hwUnavailable = true;
      await runFfmpeg(job, again.args, again.totalUs);
      return again.output;
    }
    throw err;
  }
}

function runFfmpeg(job, args, totalUs) {
  return new Promise((resolve, reject) => {
    const proc = spawn(FFMPEG, args, { cwd: OUT_DIR, stdio: ['ignore', 'pipe', 'pipe'] });
    job._proc = proc;
    let err = '';
    proc.stderr.on('data', (d) => {
      err += d.toString();
      if (err.length > 20000) err = err.slice(-20000);
    });
    proc.stdout.on('data', (d) => {
      const m = String(d).match(/out_time_us=(\d+)/);
      if (m && totalUs > 0) job.progress = Math.min(99, Math.round((+m[1] / totalUs) * 100));
    });
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {}
      reject(new Error('任务超时(1小时)，已终止'));
    }, MAX_JOB_MS);
    proc.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error('ffmpeg 启动失败: ' + e.message));
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(err.trim().split('\n').slice(-6).join('\n') || 'ffmpeg 退出码 ' + code));
    });
  });
}

// ---------------- router ----------------
module.exports = function (app, pool) {
  const upload = multer({
    storage: multer.diskStorage({
      destination: (req, file, cb) => cb(null, IN_DIR),
      filename: (req, file, cb) => cb(null, rand() + '.' + safeExt(file.originalname)),
    }),
    limits: { fileSize: MAX_UPLOAD },
  });

  // ---- status ----
  app.get('/api/video/status', (req, res) => {
    let free = null;
    try {
      free = fs.statfsSync(WS);
      free = free.bavail * free.bsize;
    } catch {}
    res.json({
      code: 200,
      message: 'success',
      data: {
        ffmpeg: !!FFMPEG,
        ffprobe: !!FFPROBE,
        version: ffmpegVersion(),
        workspace: WS,
        diskFree: free,
        hw: hwInfo(),
      },
    });
  });

  // ---- AI worker status ----
  let aiCache = { at: 0, data: null };
  app.get('/api/video/ai/status', async (req, res) => {
    try {
      if (Date.now() - aiCache.at > 15000) {
        const r = await aiSshExec(`ls ${AI_CFG.worker} >/dev/null 2>&1 && echo UP && df -h /tmp | tail -1`, () => {});
        aiCache = {
          at: Date.now(),
          data: {
            online: true,
            worker: AI_CFG.worker,
            host: AI_CFG.host,
            user: AI_CFG.user,
            disk: String(r || '').trim(),
          },
        };
      }
      res.json({ code: 200, message: 'success', data: aiCache.data });
    } catch (err) {
      res.json({
        code: 200,
        message: 'success',
        data: { online: false, error: String(err.message || err).slice(0, 300) },
      });
    }
  });

  // ---- upload ----
  app.post('/api/video/upload', upload.array('files', 10), async (req, res) => {
    try {
      const files = req.files || [];
      if (!files.length) return res.status(400).json({ code: 400, message: '未收到文件', data: null });
      const results = [];
      for (const f of files) {
        const id = f.filename;
        const item = { id, name: f.originalname, size: f.size, kind: null, meta: null, error: null };
        try {
          const ext = safeExt(f.originalname);
          if (['srt', 'ass'].includes(ext)) {
            item.kind = 'subtitle';
          } else if (['mp3', 'wav', 'flac', 'm4a', 'ogg', 'aac'].includes(ext)) {
            item.kind = 'audio';
            item.meta = probeFile(path.join(IN_DIR, id));
          } else {
            item.kind = 'video';
            item.meta = probeFile(path.join(IN_DIR, id));
          }
        } catch (e) {
          item.error = String(e.message || e).slice(0, 300);
        }
        results.push(item);
      }
      res.json({ code: 200, message: 'success', data: results });
    } catch (err) {
      res.status(500).json({ code: 500, message: '上传失败: ' + err.message, data: null });
    }
  });

  // ---- probe ----
  app.post('/api/video/probe', (req, res) => {
    try {
      const meta = probeFile(inPath(req.body.file));
      res.json({ code: 200, message: 'success', data: meta });
    } catch (err) {
      res.status(500).json({ code: 500, message: '分析失败: ' + err.message, data: null });
    }
  });

  // ---- import output as material ----
  app.post('/api/video/import', (req, res) => {
    try {
      const name = String(req.body.file || '');
      if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) {
        return res.status(400).json({ code: 400, message: '非法文件名', data: null });
      }
      const src = path.join(OUT_DIR, name);
      if (!fs.existsSync(src)) return res.status(404).json({ code: 404, message: '输出文件不存在', data: null });
      const id = rand() + '.' + safeExt(name);
      const dst = path.join(IN_DIR, id);
      fs.copyFileSync(src, dst);
      const item = {
        id,
        name: String(req.body.name || name),
        size: fs.statSync(dst).size,
        kind: null,
        meta: null,
        error: null,
      };
      try {
        const ext = safeExt(name);
        item.kind = ['mp3', 'wav', 'flac', 'm4a', 'ogg', 'aac'].includes(ext) ? 'audio' : 'video';
        item.meta = probeFile(dst);
      } catch (e) {
        item.error = String(e.message || e).slice(0, 300);
      }
      res.json({ code: 200, message: 'success', data: item });
    } catch (err) {
      res.status(500).json({ code: 500, message: '导入失败: ' + err.message, data: null });
    }
  });

  // ---- list inputs ----
  app.get('/api/video/uploads', (req, res) => {
    try {
      const items = fs
        .readdirSync(IN_DIR)
        .filter((f) => fs.statSync(path.join(IN_DIR, f)).isFile())
        .map((f) => {
          const st = fs.statSync(path.join(IN_DIR, f));
          return { id: f, name: f, size: st.size, mtime: st.mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime);
      res.json({ code: 200, message: 'success', data: items });
    } catch (err) {
      res.status(500).json({ code: 500, message: err.message, data: null });
    }
  });

  // ---- delete input ----
  app.delete('/api/video/upload/:id', (req, res) => {
    try {
      const p = inPath(req.params.id);
      fs.unlinkSync(p);
      try {
        const pr = path.join(WS, 'preview');
        ['pv-', 'pp-'].forEach(function (prf) {
          const f = path.join(pr, prf + req.params.id);
          if (fs.existsSync(f)) fs.unlinkSync(f);
        });
      } catch {}
      res.json({ code: 200, message: 'success', data: null });
    } catch (err) {
      res.status(500).json({ code: 500, message: '删除失败: ' + err.message, data: null });
    }
  });

  // ---- download source (for preview) ----
  function isFaststart(p) {
    try {
      const fd = fs.openSync(p, 'r');
      const buf = Buffer.alloc(1048576);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      const s = buf.toString('latin1', 0, n);
      const iMoov = s.indexOf('moov');
      const iMdat = s.indexOf('mdat');
      return !(iMdat >= 0 && (iMoov < 0 || iMoov > iMdat));
    } catch {
      return true;
    }
  }
  function runFfmpegSimple(args) {
    return new Promise((resolve, reject) => {
      const pr = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let err = '';
      pr.stderr.on('data', (d) => {
        err += String(d);
        if (err.length > 4000) err = err.slice(-4000);
      });
      pr.on('error', (e) => reject(new Error('ffmpeg 启动失败: ' + e.message)));
      pr.on('close', (code) =>
        code === 0
          ? resolve()
          : reject(new Error(err.trim().split('\n').slice(-3).join('\n') || 'ffmpeg 退出码 ' + code)),
      );
    });
  }
  async function faststartPath(p, id) {
    if (!/\.mp4$/i.test(id)) return p;
    const pdir = path.join(WS, 'preview');
    fs.mkdirSync(pdir, { recursive: true });
    const pp = path.join(pdir, 'pv-' + id);
    if (fs.existsSync(pp)) return pp;
    const lock = pp + '.lock';
    if (!fs.existsSync(lock)) {
      fs.writeFileSync(lock, '');
      try {
        await runFfmpegSimple([
          '-hide_banner',
          '-y',
          '-i',
          p,
          '-vf',
          'scale=1280:-2',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '25',
          '-pix_fmt',
          'yuv420p',
          '-g',
          '30',
          '-keyint_min',
          '30',
          '-sc_threshold',
          '0',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-movflags',
          '+faststart',
          pp,
        ]);
        return pp;
      } catch (e1) {
        try {
          fs.unlinkSync(pp);
        } catch {}
        try {
          await runFfmpegSimple([
            '-hide_banner',
            '-y',
            '-i',
            p,
            '-map',
            '0:v:0',
            '-map',
            '0:a:0?',
            '-c',
            'copy',
            '-movflags',
            '+faststart',
            pp,
          ]);
          return pp;
        } catch (e2) {
          try {
            fs.unlinkSync(pp);
          } catch {}
          try {
            const old = path.join(pdir, 'pp-' + id);
            if (fs.existsSync(old)) fs.unlinkSync(old);
          } catch {}
          return p;
        }
      } finally {
        try {
          fs.unlinkSync(lock);
        } catch {}
      }
    }
    for (let w = 0; w < 600 && !fs.existsSync(pp); w++) await new Promise((r) => setTimeout(r, 500));
    return fs.existsSync(pp) ? pp : p;
  }
  app.get('/api/video/source/:id', async (req, res) => {
    try {
      const id = String(req.params.id || '');
      if (!/^[\w.-]{1,120}$/.test(id)) return res.status(400).json({ code: 400, message: '非法文件名', data: null });
      let p = null;
      try {
        p = inPath(id);
      } catch (e) {
        p = null;
      }
      if (!p || !fs.existsSync(p)) {
        const pOut = path.resolve(OUT_DIR, id);
        if (fs.existsSync(pOut)) p = pOut;
      }
      if (!p || !fs.existsSync(p)) return res.status(404).json({ code: 404, message: '文件不存在', data: null });
      const serve = await faststartPath(p, id);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Accept-Ranges', 'bytes');
      res.sendFile(serve);
    } catch (err) {
      res.status(404).json({ code: 404, message: '文件不存在', data: null });
    }
  });

  // ---- create task ----
  app.post('/api/video/tasks', (req, res) => {
    try {
      const { op, ...params } = req.body || {};
      if (!op || (!OP_BUILDERS[op] && op !== 'ai'))
        return res.status(400).json({ code: 400, message: '未知操作: ' + op, data: null });
      const t = createTask(op, params);
      res.json({ code: 200, message: 'success', data: { id: t.id, status: t.status } });
    } catch (err) {
      res.status(500).json({ code: 500, message: '创建任务失败: ' + err.message, data: null });
    }
  });

  // ---- task list ----
  app.get('/api/video/tasks', (req, res) => {
    res.json({
      code: 200,
      message: 'success',
      data: tasks.map((t) => ({
        id: t.id,
        op: t.op,
        label: t.label,
        status: t.status,
        progress: t.progress,
        input: t.input,
        output: t.output,
        error: t.error,
        createdAt: t.createdAt,
        startedAt: t.startedAt,
        finishedAt: t.finishedAt,
        aiTag: t.op === 'ai' ? { aiMode: t.params.aiMode, scale: t.params.scale, aiModel: t.params.aiModel } : null,
      })),
    });
  });

  // ---- task detail ----
  app.get('/api/video/tasks/:id', (req, res) => {
    const t = findTask(req.params.id);
    if (!t) return res.status(404).json({ code: 404, message: '任务不存在', data: null });
    res.json({
      code: 200,
      message: 'success',
      data: {
        id: t.id,
        op: t.op,
        label: t.label,
        status: t.status,
        progress: t.progress,
        input: t.input,
        output: t.output,
        error: t.error,
        createdAt: t.createdAt,
        startedAt: t.startedAt,
        finishedAt: t.finishedAt,
        aiTag: t.op === 'ai' ? { aiMode: t.params.aiMode, scale: t.params.scale, aiModel: t.params.aiModel } : null,
      },
    });
  });

  // ---- cancel task ----
  app.post('/api/video/tasks/:id/cancel', (req, res) => {
    const t = findTask(req.params.id);
    if (!t) return res.status(404).json({ code: 404, message: '任务不存在', data: null });
    if (t.status === 'running' && t._proc) {
      try {
        t._proc.kill('SIGTERM');
      } catch {}
    }
    t.status = 'cancelled';
    res.json({ code: 200, message: 'success', data: null });
  });

  // ---- remove task ----
  app.delete('/api/video/tasks/:id', (req, res) => {
    const i = tasks.findIndex((t) => t.id === req.params.id);
    if (i === -1) return res.status(404).json({ code: 404, message: '任务不存在', data: null });
    const t = tasks[i];
    if (t.status === 'running') return res.status(400).json({ code: 400, message: '任务运行中，请先取消', data: null });
    tasks.splice(i, 1);
    res.json({ code: 200, message: 'success', data: null });
  });

  // ---- private share links (30 min, HMAC-signed, one file per link) ----
  const shareSecret = crypto.randomBytes(32).toString('hex');
  async function authToken(req) {
    const tok =
      (req.headers.authorization &&
        req.headers.authorization.startsWith('Bearer ') &&
        req.headers.authorization.slice(7)) ||
      (typeof req.query.t === 'string' ? req.query.t : '');
    if (!tok) return null;
    const r = await pool.query(
      `SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token = $1 AND (s.expires_at IS NULL OR s.expires_at > NOW()) AND u.is_active = true
       UNION ALL
       SELECT 1 FROM api_tokens WHERE token = $1 AND is_active = true
       AND (never_expires = true OR expires_at IS NULL OR expires_at > NOW())
       LIMIT 1`,
      [tok],
    );
    return r.rows.length ? true : null;
  }
  function makeShareToken(name) {
    const payload = Buffer.from(JSON.stringify({ n: name, exp: Date.now() + 30 * 60 * 1000 })).toString('base64url');
    const sig = crypto.createHmac('sha256', shareSecret).update(payload).digest('base64url');
    return payload + '.' + sig;
  }
  app.post('/api/video/share', async (req, res) => {
    try {
      if (!(await authToken(req))) return res.status(401).json({ code: 401, message: '未登录', data: null });
      const name = String((req.body || {}).name || '');
      if (!/^[\w.-]{1,120}$/.test(name)) return res.status(400).json({ code: 400, message: '非法文件名', data: null });
      const p = path.resolve(OUT_DIR, name);
      if (!p.startsWith(OUT_DIR + path.sep) || !fs.existsSync(p))
        return res.status(404).json({ code: 404, message: '文件不存在', data: null });
      res.json({
        code: 200,
        message: 'success',
        data: { name: name, url: '/api/video/share/' + makeShareToken(name) },
      });
    } catch (err) {
      res.status(500).json({ code: 500, message: '创建分享链接失败: ' + err.message, data: null });
    }
  });
  app.get('/api/video/share/:tok', (req, res) => {
    const s = String(req.params.tok || '');
    const i = s.lastIndexOf('.');
    if (i <= 0) return res.status(400).json({ code: 400, message: '链接无效', data: null });
    const payload = s.slice(0, i),
      sig = s.slice(i + 1);
    try {
      const expect = crypto.createHmac('sha256', shareSecret).update(payload).digest('base64url');
      const eb = Buffer.from(expect, 'ascii'),
        sb = Buffer.from(sig, 'ascii');
      if (eb.length !== sb.length || !crypto.timingSafeEqual(eb, sb))
        return res.status(400).json({ code: 400, message: '链接无效', data: null });
      const p2 = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (!p2 || !p2.n || !p2.exp || Date.now() > p2.exp)
        return res.status(410).json({ code: 410, message: '链接已过期', data: null });
      const p = path.resolve(OUT_DIR, String(p2.n));
      if (!p.startsWith(OUT_DIR + path.sep) || !fs.existsSync(p))
        return res.status(404).json({ code: 404, message: '文件不存在', data: null });
      res.download(p, String(p2.n));
    } catch (err) {
      res.status(400).json({ code: 400, message: '链接无效', data: null });
    }
  });

  // ---- download output ----
  app.get('/api/video/files/:name', async (req, res) => {
    const tok =
      (req.headers.authorization &&
        req.headers.authorization.startsWith('Bearer ') &&
        req.headers.authorization.slice(7)) ||
      (typeof req.query.t === 'string' ? req.query.t : '');
    if (!tok) return res.status(401).json({ code: 401, message: '未登录', data: null });
    try {
      const r = await pool.query(
        `SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token = $1 AND (s.expires_at IS NULL OR s.expires_at > NOW()) AND u.is_active = true
         UNION ALL
         SELECT 1 FROM api_tokens WHERE token = $1 AND is_active = true
         AND (never_expires = true OR expires_at IS NULL OR expires_at > NOW())
         LIMIT 1`,
        [tok],
      );
      if (!r.rows.length) return res.status(401).json({ code: 401, message: '令牌无效或已过期', data: null });
    } catch (err) {
      return res.status(500).json({ code: 500, message: '鉴权失败: ' + err.message, data: null });
    }
    const name = String(req.params.name || '');
    if (!/^[\w.-]{1,120}$/.test(name)) return res.status(400).json({ code: 400, message: '非法文件名', data: null });
    const p = path.resolve(OUT_DIR, name);
    if (!p.startsWith(OUT_DIR + path.sep) || !fs.existsSync(p))
      return res.status(404).json({ code: 404, message: '文件不存在', data: null });
    res.download(p, name);
  });

  // ---- delete output ----
  app.delete('/api/video/files/:name', (req, res) => {
    const name = String(req.params.name || '');
    if (!/^[\w.-]{1,120}$/.test(name)) return res.status(400).json({ code: 400, message: '非法文件名', data: null });
    const p = path.resolve(OUT_DIR, name);
    if (!p.startsWith(OUT_DIR + path.sep) || !fs.existsSync(p))
      return res.status(404).json({ code: 404, message: '文件不存在', data: null });
    try {
      fs.unlinkSync(p);
    } catch {}
    res.json({ code: 200, message: 'success', data: null });
  });

  // ---- outputs list ----
  app.get('/api/video/outputs', (req, res) => {
    try {
      const items = fs
        .readdirSync(OUT_DIR)
        .filter((f) => fs.statSync(path.join(OUT_DIR, f)).isFile())
        .map((f) => {
          const st = fs.statSync(path.join(OUT_DIR, f));
          return { name: f, size: st.size, mtime: st.mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime);
      res.json({ code: 200, message: 'success', data: items });
    } catch (err) {
      res.status(500).json({ code: 500, message: err.message, data: null });
    }
  });
};
