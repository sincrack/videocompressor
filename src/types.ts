export interface TrackInfo {
  index: number;
  type: 'video' | 'audio' | 'subtitle';
  codec: string;
  language?: string;
  title?: string;
}

export interface MediaInfo {
  filePath: string;
  show?: string;
  season?: string;
  episode?: string;
  title?: string;
  tracks: TrackInfo[];
  sizeBytes?: number;
  duration?: number;
}

// Lifecycle: probing -> review -> queued -> processing -> completed | error
export type JobStatus = 'probing' | 'review' | 'queued' | 'processing' | 'completed' | 'error';

export interface Job {
  id: string;
  filePath: string;
  fileName: string;
  outputName: string;
  mediaInfo: MediaInfo | null;
  status: JobStatus;
  progress: number;
  timeRemaining?: string;
  eta?: string;
  etaSec?: number;
  fps?: number;
  error?: string;
  note?: string;
  selectedAudio: number[];
  selectedSubtitles: number[];
  logs?: string[];
  originalSize?: number;
  compressedSize?: number;
}
