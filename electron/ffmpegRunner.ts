import { spawn } from 'node:child_process';
import fs from 'node:fs';
import ffmpegPath from 'ffmpeg-static';
// @ts-ignore
import ffprobeStatic from 'ffprobe-static';
import { TrackInfo, MediaInfo } from '../src/types';

export async function getMediaInfo(filePath: string): Promise<MediaInfo> {
  const ffprobePath = ffprobeStatic.path.replace('app.asar', 'app.asar.unpacked');
  return new Promise((resolve, reject) => {
    const ffprobe = spawn(ffprobePath, [
      '-v', 'error',
      '-show_entries', 'stream=index,codec_type,codec_name:stream_tags=language,title:format_tags=show,season_number,episode_id,title',
      '-of', 'json',
      filePath
    ]);

    let output = '';
    ffprobe.stdout.on('data', (data) => {
      output += data.toString();
    });

    ffprobe.stderr.on('data', (data) => {
      console.error(`ffprobe stderr: ${data}`);
    });

    ffprobe.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ffprobe exited with code ${code}`));
        return;
      }
      try {
        const info = JSON.parse(output);
        const formatTags = info.format?.tags || {};
        const tracks: TrackInfo[] = info.streams.map((s: any) => ({
          index: s.index,
          type: s.codec_type,
          codec: s.codec_name,
          language: s.tags?.language,
          title: s.tags?.title
        }));
        let sizeBytes = 0;
        try {
          sizeBytes = fs.statSync(filePath).size;
        } catch (e) {
          console.error('Error reading file size:', e);
        }

        resolve({ 
          filePath, 
          show: formatTags.show,
          season: formatTags.season_number,
          episode: formatTags.episode_id,
          title: formatTags.title,
          tracks,
          sizeBytes
        });
      } catch (err) {
        reject(err);
      }
    });
  });
}

export interface EncodeOptions {
  jobId: string;
  inputPath: string;
  outputPath: string;
  hardwareProfile: string; // 'hevc_qsv', 'hevc_nvenc', 'hevc_amf', 'hevc_videotoolbox', 'libx265'
  globalQuality: string;
  selectedAudioIndices: number[];
  selectedSubtitleIndices: number[];
  onProgress?: (percent: number, timeStr: string, fps: number) => void;
  onLog?: (msg: string) => void;
}

interface AttemptConfig {
  videoCodec: string;
  subCodec: 'copy' | 'ass';
}

const activeProcesses = new Map<string, any>();

export function cancelEncoding(jobId: string) {
  const proc = activeProcesses.get(jobId);
  if (proc) {
    proc.kill('SIGKILL');
    activeProcesses.delete(jobId);
  }
}

function buildFfmpegArgs(options: EncodeOptions, attempt: AttemptConfig): string[] {
  const args = [
    '-y', // Overwrite
    '-i', options.inputPath,
  ];

  // Map video (always map the first video track)
  args.push('-map', '0:v:0');

  // Map selected audio
  options.selectedAudioIndices.forEach(idx => {
    args.push('-map', `0:${idx}`);
  });

  // Map selected subtitles
  options.selectedSubtitleIndices.forEach(idx => {
    args.push('-map', `0:${idx}`);
  });

  // Video codec and quality (each encoder has its own dialect)
  args.push('-c:v', attempt.videoCodec);

  if (attempt.videoCodec === 'hevc_videotoolbox') {
    // VideoToolbox does not understand -preset; it uses its own q:v scale
    args.push('-q:v', '50');
  } else if (attempt.videoCodec === 'hevc_amf') {
    // AMF has no "medium" preset; it uses -quality plus a rate control mode
    args.push('-quality', 'balanced');
    args.push('-rc', 'cqp', '-qp_i', options.globalQuality, '-qp_p', options.globalQuality);
  } else if (attempt.videoCodec === 'hevc_nvenc') {
    args.push('-preset', 'medium');
    // -cq only takes effect with an explicit rate control mode; -b:v 0 lets quality drive size
    args.push('-rc', 'vbr', '-cq', options.globalQuality, '-b:v', '0');
  } else if (attempt.videoCodec === 'hevc_qsv') {
    args.push('-preset', 'medium');
    args.push('-global_quality', options.globalQuality);
  } else {
    // libx265 (CPU)
    args.push('-preset', 'medium');
    args.push('-crf', options.globalQuality);
  }

  // Audio codec
  if (options.selectedAudioIndices.length > 0) {
    args.push('-c:a', 'copy');
  }

  // Subtitle codec (output is always Matroska; 'ass' is the safe conversion fallback)
  if (options.selectedSubtitleIndices.length > 0) {
    args.push('-c:s', attempt.subCodec);
  }

  // -progress must come BEFORE the output file so it applies to it
  args.push('-progress', '-', '-nostats');

  // Output
  args.push(options.outputPath);

  return args;
}

function spawnAttempt(options: EncodeOptions, args: string[]): Promise<{ code: number | null; stderrLog: string }> {
  return new Promise((resolve) => {
    console.log(`Starting ffmpeg with args: ${args.join(' ')}`);

    // @ts-ignore
    const ffmpegExe = ffmpegPath.replace('app.asar', 'app.asar.unpacked');
    const ffmpeg = spawn(ffmpegExe, args);
    activeProcesses.set(options.jobId, ffmpeg);

    let durationSeconds = 1; // Default to avoid division by zero
    let stderrLog = '';
    let currentFps = 0;

    // Time parser
    const timeToSeconds = (timeStr: string) => {
      const parts = timeStr.split(':');
      if (parts.length !== 3) return 0;
      return parseFloat(parts[0]) * 3600 + parseFloat(parts[1]) * 60 + parseFloat(parts[2]);
    };

    ffmpeg.stderr.on('data', (data) => {
      const msg = data.toString();
      stderrLog += msg + '\n';
      if (options.onLog) options.onLog(msg);
      // Extract duration from initial info
      const durationMatch = msg.match(/Duration: (\d{2}:\d{2}:\d{2}\.\d{2})/);
      if (durationMatch) {
        durationSeconds = timeToSeconds(durationMatch[1]);
      }
    });

    ffmpeg.stdout.on('data', (data) => {
      const msg = data.toString();
      if (options.onLog) options.onLog(msg);

      const fpsMatch = msg.match(/fps=\s*([\d.]+)/);
      if (fpsMatch) {
        currentFps = parseFloat(fpsMatch[1]);
      }

      // Parse progress output
      const timeMatch = msg.match(/out_time=(\d{2}:\d{2}:\d{2}\.\d{6})/);
      if (timeMatch && options.onProgress) {
        const outTimeStr = timeMatch[1].substring(0, 11); // get HH:MM:SS.ms
        const outTimeSeconds = timeToSeconds(outTimeStr);
        let percent = Math.min(100, Math.max(0, Math.round((outTimeSeconds / durationSeconds) * 100)));
        options.onProgress(percent, outTimeStr, currentFps);
      }
    });

    ffmpeg.on('close', (code) => {
      activeProcesses.delete(options.jobId);
      resolve({ code, stderrLog });
    });

    ffmpeg.on('error', (err: Error) => {
      activeProcesses.delete(options.jobId);
      resolve({ code: -1, stderrLog: stderrLog + '\n' + err.message });
    });
  });
}

export async function startEncoding(options: EncodeOptions): Promise<void> {
  const wantsSubs = options.selectedSubtitleIndices.length > 0;
  const baseCodec = options.hardwareProfile || 'libx265';

  // Graceful degradation ladder:
  // 1) Requested encoder + subtitle copy
  // 2) Requested encoder + subtitles converted to ASS (PGS/WebVTT/DVB cannot be copied to MKV)
  // 3) CPU libx265 fallback (10-bit sources, unsupported HW encoder, etc.)
  const attempts: AttemptConfig[] = [{ videoCodec: baseCodec, subCodec: 'copy' }];
  if (wantsSubs) attempts.push({ videoCodec: baseCodec, subCodec: 'ass' });
  if (baseCodec !== 'libx265') {
    attempts.push({ videoCodec: 'libx265', subCodec: wantsSubs ? 'ass' : 'copy' });
  }

  let lastCode: number | null = null;
  let lastError = '';

  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i];
    const { code, stderrLog } = await spawnAttempt(options, buildFfmpegArgs(options, attempt));

    if (code === 0) return;

    // Killed by the user: never retry
    if (code === null) {
      throw new Error(`Cancelado por el usuario`);
    }

    lastCode = code;
    const logLines = stderrLog.trim().split('\n');
    lastError = logLines.slice(-5).join('\n');

    const next = attempts[i + 1];
    if (next && options.onLog) {
      options.onLog(`\n⚠️ FFmpeg falló con ${attempt.videoCodec} (subtítulos: ${attempt.subCodec}). Reintentando con ${next.videoCodec} (subtítulos: ${next.subCodec})...\n`);
    }
  }

  throw new Error(`FFmpeg falló (código ${lastCode}):\n${lastError}`);
}
