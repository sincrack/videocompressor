import { useState, useEffect, useRef } from 'react'
import { Settings2, FolderDown, Video, Play, CheckCircle2, AlertCircle, Loader2, Edit3, Key, Languages, Clapperboard, XCircle, X, Search, Film, Tv, Trash2, Terminal, HardDrive, ListChecks, FileText, ChevronUp, ChevronDown, GripVertical } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import { getVersion } from '@tauri-apps/api/app'
import { openUrl } from '@tauri-apps/plugin-opener'
import { check as checkUpdater } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'
import { confirm as dialogConfirm } from '@tauri-apps/plugin-dialog'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { open } from '@tauri-apps/plugin-dialog'
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification'
import { Job, MediaInfo, TrackInfo } from './types'
import logo from './assets/sincrack_logo.png'

async function notify(title: string, body: string) {
  try {
    let granted = await isPermissionGranted()
    if (!granted) granted = (await requestPermission()) === 'granted'
    if (granted) sendNotification({ title, body })
  } catch (err) {
    console.error('Notification error:', err)
  }
}

const COMMON_LANGS = [
  { code: 'spa', label: 'Español (spa)' },
  { code: 'eng', label: 'Inglés (eng)' },
  { code: 'kor', label: 'Coreano (kor)' },
  { code: 'jpn', label: 'Japonés (jpn)' },
  { code: 'por', label: 'Portugués (por)' },
  { code: 'fra', label: 'Francés (fra)' },
  { code: 'deu', label: 'Alemán (deu)' },
  { code: 'ita', label: 'Italiano (ita)' },
];

// Aliases de código de idioma: muchos rips etiquetan con ISO 639-1 de dos
// letras ("es", "en") donde los ajustes usan ISO 639-2/T ("spa", "eng").
const LANG_ALIASES: Record<string, string> = {
  es: 'spa', en: 'eng', fr: 'fra', pt: 'por', de: 'deu', it: 'ita',
  ko: 'kor', ja: 'jpn', zh: 'chi', ru: 'rus', ar: 'ara', ca: 'cat',
};

// Palabras que delatan variante regional en el título de la pista. En MKV el
// idioma es siempre "spa"/"es" pelado; lo único que distingue latino de
// castellano suele ser el NAME: del track.
const LATIN_MARKERS = ['latino', 'latam', 'latin', 'es-lat', 'spa-lat'];

// Normaliza un código de idioma de pista ("ES", "es-419", "spa") a ISO 639-2/T
const normalizeLang = (raw?: string): string => {
  if (!raw) return '';
  const base = raw.toLowerCase().trim().split('-')[0];
  return LANG_ALIASES[base] || base;
};

const sanitizeName = (name: string) => {
  if (!name) return '';
  return name.replace(/[\\/:*?"<>|]/g, '');
};

const fmtDur = (secs: number) => {
  const s = Math.max(0, Math.round(secs));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${m}:${String(ss).padStart(2, '0')}`;
};

// Comparación semver sencilla ("v1.2.10" > "v1.2.9")
const isNewerTag = (tag: string, current: string) => {
  const a = tag.replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  const b = current.split('-')[0].split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const x = a[i] ?? 0, y = b[i] ?? 0;
    if (x > y) return true;
    if (x < y) return false;
  }
  return false;
};

const formatBytes = (bytes: number, decimals = 2) => {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
};

const STATUS_LABELS: Record<string, string> = {
  probing: 'ANALIZANDO',
  review: 'REVISAR',
  queued: 'EN COLA',
  processing: 'CODIFICANDO',
  completed: 'COMPLETADO',
  error: 'ERROR',
};

function App() {
  const [profile, setProfile] = useState(localStorage.getItem('hwProfile') || '');
  const [quality, setQuality] = useState('28');
  const [outDir, setOutDir] = useState<string | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);

  // Configuración persistente
  const [showSettings, setShowSettings] = useState(false);
  const [prefLangs, setPrefLangs] = useState<string[]>(JSON.parse(localStorage.getItem('prefLangsList') || '["spa", "eng"]'));
  const [tmdbKey, setTmdbKey] = useState(localStorage.getItem('tmdbKey') || '');

  // Aviso de actualización: una comprobación al día contra la Release de GitHub
  const REPO_LATEST = 'https://api.github.com/repos/sincrack/videocompressor/releases/latest';
  const [appVersion, setAppVersion] = useState('');
  const [latestRelease, setLatestRelease] = useState<{ tag: string; url: string } | null>(null);
  const [upToDate, setUpToDate] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  
  // Auto-apagado y suspensión (Desactivados por defecto)
  const [autoShutdown, setAutoShutdown] = useState<boolean>(localStorage.getItem('autoShutdown') === 'true');
  const [autoSleep, setAutoSleep] = useState<boolean>(localStorage.getItem('autoSleep') === 'true');
  
  // Cuenta atrás y Logs en vivo
  const [countdown, setCountdown] = useState<number | null>(null);
  const [countdownType, setCountdownType] = useState<'shutdown' | 'sleep' | null>(null);
  const [viewingLogsJobId, setViewingLogsJobId] = useState<string | null>(null);
  const [lifetimeSaved, setLifetimeSaved] = useState<number>(() => {
    const saved = localStorage.getItem('lifetimeSaved');
    return saved ? parseInt(saved, 10) : 0;
  });
  const [moveToTrash, setMoveToTrash] = useState<boolean>(localStorage.getItem('moveToTrash') === 'true');

  // Control de la cola de compresión secuencial
  const [isQueueActive, setIsQueueActive] = useState(false);
  const isQueueActiveRef = useRef(false);
  const processingJobIdRef = useRef<string | null>(null);
  const queueProcessedCountRef = useRef(0);
  const queueHasErrorsRef = useRef(false);

  useEffect(() => {
    isQueueActiveRef.current = isQueueActive;
  }, [isQueueActive]);

  // Estado para el modal TMDB (FileBot style)
  const [showTmdbModal, setShowTmdbModal] = useState(false);
  const [tmdbType, setTmdbType] = useState<'tv' | 'movie'>('tv');
  const [tmdbQuery, setTmdbQuery] = useState('');
  const [tmdbResults, setTmdbResults] = useState<any[]>([]);
  const [tmdbSelectedId, setTmdbSelectedId] = useState<number | null>(null);
  const [tmdbPreviewMap, setTmdbPreviewMap] = useState<Record<string, string>>({});
  const [tmdbIsLoading, setTmdbIsLoading] = useState(false);

  useEffect(() => { localStorage.setItem('prefLangsList', JSON.stringify(prefLangs)); }, [prefLangs]);
  useEffect(() => { localStorage.setItem('tmdbKey', tmdbKey); }, [tmdbKey]);
  useEffect(() => { localStorage.setItem('autoShutdown', String(autoShutdown)); }, [autoShutdown]);
  useEffect(() => { localStorage.setItem('autoSleep', String(autoSleep)); }, [autoSleep]);
  useEffect(() => { localStorage.setItem('lifetimeSaved', String(lifetimeSaved)); }, [lifetimeSaved]);
  useEffect(() => { localStorage.setItem('moveToTrash', String(moveToTrash)); }, [moveToTrash]);

  useEffect(() => {
    if (countdown === null) return;
    if (countdown === 0) {
      if (countdownType === 'shutdown') {
        invoke('shutdown_system');
      } else if (countdownType === 'sleep') {
        invoke('suspend_system');
      }
      setCountdown(null);
      setCountdownType(null);
      return;
    }

    const timer = setTimeout(() => {
      setCountdown(prev => (prev !== null ? prev - 1 : null));
    }, 1000);

    return () => clearTimeout(timer);
  }, [countdown, countdownType]);
  
  useEffect(() => {
    if (!profile) {
      invoke<string>('detect_gpu').then(gpuProfile => {
        setProfile(gpuProfile);
        localStorage.setItem('hwProfile', gpuProfile);
      });
    } else {
      localStorage.setItem('hwProfile', profile);
    }
  }, [profile]);

  // Comprobación de actualización: automática una vez al día; el botón de ajustes fuerza.
  const runUpdateCheck = async (force = false) => {
    setCheckingUpdate(true);
    try {
      const version = await getVersion();
      setAppVersion(version);
      const dismissed = localStorage.getItem('updateDismissed') || '';
      const today = new Date().toISOString().slice(0, 10);
      const apply = (tag: string, url: string) => {
        if (isNewerTag(tag, version)) {
          setUpToDate(false);
          if (force || dismissed !== tag) setLatestRelease({ tag, url });
        } else {
          setUpToDate(true);
          setLatestRelease(null);
        }
      };
      if (!force && localStorage.getItem('updateCheckDay') === today) {
        const cached = (localStorage.getItem('updateLatest') || '').split('|');
        if (cached[0] && cached[1]) apply(cached[0], cached[1]);
        return;
      }
      const res = await fetch(REPO_LATEST, { headers: { 'Accept': 'application/vnd.github+json' } });
      if (!res.ok) return;
      const data = await res.json();
      const tag = typeof data?.tag_name === 'string' ? data.tag_name : '';
      const url = typeof data?.html_url === 'string' ? data.html_url : '';
      if (tag && url) {
        localStorage.setItem('updateCheckDay', today);
        localStorage.setItem('updateLatest', `${tag}|${url}`);
        apply(tag, url);
      }
    } catch { /* sin conexión o API caprichosa: silencio, nunca molestia */ }
    finally { setCheckingUpdate(false); }
  };
  useEffect(() => { runUpdateCheck(); }, []);

  // Instala la actualización in situ (plugin updater) y reinicia; si algo falla,
  // abre la página de la Release para descargar a mano.
  const [installing, setInstalling] = useState(false);
  const installUpdate = async (tag: string, url: string) => {
    const ok = await dialogConfirm(
      `Descargar e instalar ${tag}. La aplicación se reiniciará al terminar (una cola en marcha se interrumpiría). ¿Continuar?`,
      { title: 'Actualizar', kind: 'info' }
    );
    if (!ok) return;
    localStorage.setItem('updateDismissed', tag);
    setInstalling(true);
    try {
      const upd = await checkUpdater();
      if (!upd) { setInstalling(false); await openUrl(url); setLatestRelease(null); return; }
      await upd.downloadAndInstall();
      await relaunch();
    } catch (e: any) {
    setInstalling(false);
    alert(`El actualizador no pudo completar la instalación (${String(e?.message ?? e)}). Abro la página de la Release para descargar a mano.`);
    openUrl(url).catch(() => {});
    }
  };

  useEffect(() => {
    if (viewingLogsJobId) {
      const el = document.getElementById('logs-container');
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    }
  }, [jobs, viewingLogsJobId]);

  useEffect(() => {
    if (!isQueueActive) return;

    // Verificar si ya hay alguna tarea ejecutándose
    const processingJob = jobs.find(j => j.status === 'processing');
    if (processingJob) {
      return;
    }

    // Buscar la siguiente tarea en cola
    const nextJob = jobs.find(j => j.status === 'queued');
    if (nextJob) {
      if (processingJobIdRef.current !== nextJob.id) {
        processingJobIdRef.current = nextJob.id;
        startJob(nextJob);
      }
    } else {
      // Cola finalizada
      setIsQueueActive(false);
      processingJobIdRef.current = null;

      if (queueProcessedCountRef.current > 0) {
        if (queueHasErrorsRef.current) {
          notify("SinCracK Video Compressor", "La cola de compresión ha finalizado con algunos errores.");
        } else {
          notify("SinCracK Video Compressor", "¡Todos los vídeos se han comprimido correctamente!");
        }

        if (autoShutdown) {
          setCountdownType('shutdown');
          setCountdown(60);
        } else if (autoSleep) {
          setCountdownType('sleep');
          setCountdown(60);
        }
      }
      queueProcessedCountRef.current = 0;
      queueHasErrorsRef.current = false;
    }
  }, [isQueueActive, jobs]);

  const handleSelectOutDir = async () => {
    const dir = await open({ directory: true, title: 'Elige el directorio de salida' });
    if (typeof dir === 'string') setOutDir(dir);
  };

  const processSelectedFiles = async (files: string[]) => {
    if (!files || files.length === 0) return;

    const newJobs: Job[] = files.map(file => {
      const origName = file.split('\\').pop() || file.split('/').pop() || file;
      return {
        id: Math.random().toString(36).substring(7),
        filePath: file,
        fileName: origName,
        outputName: origName.replace(/\.[^/.]+$/, "") + '_h265.mkv',
        mediaInfo: null,
        status: 'probing',
        progress: 0,
        selectedAudio: [],
        selectedSubtitles: []
      };
    });

    setJobs(prev => [...prev, ...newJobs]);

    for (const job of newJobs) {
      try {
        const info = await invoke<MediaInfo>('get_media_info', { path: job.filePath });
        
        const isMatch = (t: TrackInfo) => {
          if (prefLangs.length === 0) return true;
          const lang = normalizeLang(t.language);
          const title = (t.title || '').toLowerCase();
          return prefLangs.some(pref => lang === pref || title.includes(pref));
        };

        const audioTracks = info.tracks.filter((t: TrackInfo) => t.type === 'audio');
        const langCount: Record<string, number> = {};
        for (const t of audioTracks) {
          const l = normalizeLang(t.language);
          langCount[l] = (langCount[l] || 0) + 1;
        };

        const selectedAudio = audioTracks.filter((t: TrackInfo) => {
          const und = !t.language || t.language.toLowerCase() === 'und' || t.language.toLowerCase() === 'undetermined';
          if (!isMatch(t) && !und) return false;
          // Desempate de duplicados del mismo idioma: al no haber subregión en
          // MKV, si la pista no marca variante latina y hay otra del mismo
          // idioma, asumimos la convención de este ripper (castellano = última).
          if (und) return true;
          const lang = normalizeLang(t.language);
          const title = (t.title || '').toLowerCase();
          const looksLatin = LATIN_MARKERS.some(m => title.includes(m));
          if (!looksLatin && langCount[lang] > 1) {
            const lastIdx = audioTracks
              .filter(x => normalizeLang(x.language) === lang && !LATIN_MARKERS.some(m => (x.title || '').toLowerCase().includes(m)))
              .slice(-1)[0];
            return lastIdx ? t.index === lastIdx.index : true;
          }
          return true;
        }).map((t: TrackInfo) => t.index);
        const selectedSubtitles = info.tracks.filter((t: TrackInfo) => t.type === 'subtitle' && isMatch(t)).map((t: TrackInfo) => t.index);

        let newOutputName = job.outputName;
        if (info.show && info.season && info.episode) {
          const s = String(info.season).padStart(2, '0');
          const e = String(info.episode).padStart(2, '0');
          newOutputName = `${sanitizeName(info.show)} - S${s}E${e}.mkv`;
        } else {
          const match = job.fileName.match(/^(.*?)(?:[\s_.-]*)(?:s(\d+)e(\d+)|(\d+)x(\d+))/i);
          if (match) {
            const possibleShowName = match[1].replace(/[._]/g, ' ').trim();
            const s = String(match[2] || match[4]).padStart(2, '0');
            const e = String(match[3] || match[5]).padStart(2, '0');
            
            if (possibleShowName) {
              newOutputName = `${sanitizeName(possibleShowName)} - S${s}E${e}.mkv`;
            } else {
              newOutputName = `S${s}E${e}.mkv`;
            }
          }
        }

        setJobs(prev => prev.map(j => {
          if (j.id === job.id) {
            return {
              ...j,
              mediaInfo: info,
              outputName: newOutputName,
              selectedAudio,
              selectedSubtitles,
              originalSize: info.sizeBytes || 0,
              note: (() => {
                const v = info.tracks.find(t => t.type === 'video');
                return !!v && v.codec.toLowerCase().includes('hevc') && /_h265$/i.test(job.fileName.replace(/\.[^.]+$/, ''))
                  ? 'Ya comprimido por esta app'
                  : undefined;
              })(),
              status: 'review' as const
            };
          }
          return j;
        }));
      } catch (err: any) {
        const msg = typeof err === 'string' ? err : err?.message ?? String(err)
        setJobs(prev => prev.map(j => j.id === job.id ? { ...j, status: 'error', error: msg } : j));
      }
    }
  };

  const handleAddFiles = async () => {
    const files = await open({
      multiple: true,
      title: 'Añade tus vídeos',
      filters: [{ name: 'Videos', extensions: ['mkv', 'mp4', 'avi', 'mov'] }]
    });
    if (!files) return;
    await processSelectedFiles(Array.isArray(files) ? files : [files]);
  };

  // En Tauri el arrastre nativo no expone rutas en el evento HTML5: se escuchan
  // los eventos del webview y las carpetas se expanden por Rust (scan_paths).
  const processSelectedFilesRef = useRef(processSelectedFiles);
  processSelectedFilesRef.current = processSelectedFiles;

  const processDroppedPaths = async (paths: string[]) => {
    try {
      const videoFiles = await invoke<string[]>('scan_paths', { paths });
      if (videoFiles.length === 0) return;
      await processSelectedFilesRef.current(videoFiles);
    } catch (err) {
      console.error('Error scanning dropped paths:', err);
    }
  };

  useEffect(() => {
    let unlisten: UnlistenFn | null = null;
    let disposed = false;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === 'drop' && event.payload.paths.length > 0) {
          processDroppedPaths(event.payload.paths);
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const removeJob = (jobId: string) => {
    setJobs(prev => prev.filter(j => j.id !== jobId));
  };

  // Reordenar la cola: la codificación consume jobs.find(status==='queued') en
  // orden de array, así que reordenar el array reordena la cola real.
  const isReorderable = (j: Job) => j.status === 'review' || j.status === 'queued' || j.status === 'error';

  const moveJob = (jobId: string, delta: number) => {
    setJobs(prev => {
      const i = prev.findIndex(j => j.id === jobId);
      if (i < 0 || !isReorderable(prev[i])) return prev;
      let t = i + delta;
      while (t >= 0 && t < prev.length && !isReorderable(prev[t])) t += delta;
      if (t < 0 || t >= prev.length || t === i) return prev;
      const next = [...prev];
      const [item] = next.splice(i, 1);
      next.splice(t, 0, item);
      return next;
    });
  };

  const moveJobTo = (jobId: string, targetIndex: number) => {
    setJobs(prev => {
      const i = prev.findIndex(j => j.id === jobId);
      if (i < 0 || i === targetIndex || targetIndex < 0 || targetIndex >= prev.length) return prev;
      if (!isReorderable(prev[i])) return prev;
      const next = [...prev];
      const [item] = next.splice(i, 1);
      next.splice(targetIndex, 0, item);
      return next;
    });
  };

  const canMoveJob = (jobId: string, delta: number): boolean => {
    const i = jobs.findIndex(j => j.id === jobId);
    if (i < 0 || !isReorderable(jobs[i])) return false;
    let t = i + delta;
    while (t >= 0 && t < jobs.length && !isReorderable(jobs[t])) t += delta;
    return t >= 0 && t < jobs.length;
  };

  const [dragJobId, setDragJobId] = useState<string | null>(null);
  const [dragArmedId, setDragArmedId] = useState<string | null>(null);

  // --- TMDB Modal Logic ---

  const searchTmdb = async () => {
    if (!tmdbKey) return alert('Configura la API Key en Ajustes Avanzados primero.');
    if (!tmdbQuery) return;
    
    setTmdbIsLoading(true);
    setTmdbSelectedId(null);
    setTmdbPreviewMap({});
    
    try {
      const endpoint = tmdbType === 'tv' ? 'search/tv' : 'search/movie';
      const res = await fetch(`https://api.themoviedb.org/3/${endpoint}?api_key=${tmdbKey}&query=${encodeURIComponent(tmdbQuery)}&language=es-ES`);
      const data = await res.json();
      if (data.results) {
        setTmdbResults(data.results.slice(0, 10)); // Mostrar top 10
      }
    } catch (e: any) {
      alert('Error contactando TMDB: ' + e.message);
    }
    setTmdbIsLoading(false);
  };

  // Genera los nombres propuestos para los trabajos dados a partir de un resultado TMDB.
  const computePreviews = async (result: any, targetJobs: Job[]): Promise<Record<string, string>> => {
    const previews: Record<string, string> = {};

    if (tmdbType === 'movie') {
      const year = result.release_date ? result.release_date.substring(0, 4) : '';
      const cleanTitle = sanitizeName(result.title || result.name);
      const yearStr = year ? ` (${year})` : '';
      
      for (const job of targetJobs) {
        previews[job.id] = `${cleanTitle}${yearStr}.mkv`;
      }
    } else {
      // Para series: analizar temporada por cada archivo
      const seriesName = sanitizeName(result.name);
      const seasonMap = new Map<number, Job[]>();
      
      for (const job of jobs.filter(j => j.status === 'review' || j.status === 'queued')) {
        const match = job.fileName.match(/(\d+)x(\d+)/i) || job.fileName.match(/s(\d+)e(\d+)/i) || job.fileName.match(/episodio (\d+)/i);
        let season = 1;
        let episode = 1;
        if (match) {
          if (match.length > 2) {
            season = parseInt(match[1], 10);
            episode = parseInt(match[2], 10);
          } else {
            episode = parseInt(match[1], 10);
          }
        }
        (job as any)._tempSeason = season;
        (job as any)._tempEpisode = episode;
        
        if (!seasonMap.has(season)) seasonMap.set(season, []);
        seasonMap.get(season)!.push(job);
      }

      for (const [season, seasonJobs] of seasonMap.entries()) {
        try {
          const res = await fetch(`https://api.themoviedb.org/3/tv/${result.id}/season/${season}?api_key=${tmdbKey}&language=es-ES`);
          if (!res.ok) continue;
          const data = await res.json();
          if (data.episodes) {
            for (const job of seasonJobs) {
              const epNum = (job as any)._tempEpisode;
              const tmdbEp = data.episodes.find((e: any) => e.episode_number === epNum);
              if (tmdbEp) {
                const sStr = String(season).padStart(2, '0');
                const eStr = String(tmdbEp.episode_number).padStart(2, '0');
                const cleanTitle = sanitizeName(tmdbEp.name);
                previews[job.id] = `${seriesName} - S${sStr}E${eStr} - ${cleanTitle}.mkv`;
              } else {
                 // Fallback si no encuentra el episodio en la season
                 const sStr = String(season).padStart(2, '0');
                 const eStr = String(epNum).padStart(2, '0');
                 previews[job.id] = `${seriesName} - S${sStr}E${eStr}.mkv`;
              }
            }
          }
        } catch(e) {
          console.error(e);
        }
      }
    }
    
    return previews;
  };

  const selectTmdbResult = async (result: any) => {
    setTmdbSelectedId(result.id);
    setTmdbIsLoading(true);
    const previews = await computePreviews(result, jobs.filter(j => j.status === 'review' || j.status === 'queued'));
    setTmdbPreviewMap(previews);
    setTmdbIsLoading(false);
  };

  // Con el renombrador abierto y un resultado ya elegido, los ficheros que
  // lleguen de arrastre (ventana global) se bautizan también automáticamente.
  useEffect(() => {
    if (!showTmdbModal || !tmdbSelectedId || tmdbIsLoading) return;
    const result = tmdbResults.find(r => r.id === tmdbSelectedId);
    if (!result) return;
    const missing = jobs.filter(j => (j.status === 'review' || j.status === 'queued') && tmdbPreviewMap[j.id] === undefined);
    if (missing.length === 0) return;
    let cancelled = false;
    computePreviews(result, missing).then(extra => {
      if (cancelled) return;
      setTmdbPreviewMap(prev => {
        const next = { ...prev };
        for (const [k, v] of Object.entries(extra)) if (next[k] === undefined) next[k] = v;
        return next;
      });
    });
    return () => { cancelled = true; };
  }, [jobs, showTmdbModal, tmdbSelectedId, tmdbIsLoading, tmdbResults, tmdbPreviewMap]);

  const applyTmdbPreview = () => {
    setJobs(prev => prev.map(j => {
      if (tmdbPreviewMap[j.id]) {
        return { ...j, outputName: tmdbPreviewMap[j.id] };
      }
      return j;
    }));
    setShowTmdbModal(false);
  };

  const renameInPlace = async (jobId: string) => {
    const job = jobs.find(j => j.id === jobId);
    if (!job) return;
    const newName = /\.[^.]+$/.test(job.outputName) ? job.outputName : job.outputName + '.mkv';
    try {
      const res = await invoke<string>('rename_file', { path: job.filePath, newName });
      const base = res.replace(/\\/g, '/').split('/').pop() || newName;
      setJobs(prev => prev.map(j => j.id === jobId ? { ...j, filePath: res, fileName: base } : j));
    } catch (err) {
      alert(typeof err === 'string' ? err : (err as any)?.message || String(err));
    }
  };

  // «Aplicar y renombrar en disco»: renombrador autónomo — cambia los ficheros
  // en su carpeta (sin comprimir) y de paso fija el nombre de salida. Solo
  // renombra los que tienen nombre propuesto en la lista, y no los que ya lo
  // tienen; los conflictos (destino ocupado) se informan todos de golpe.
  const applyTmdbPreviewAndRenameOnDisk = async () => {
    let renamed = 0;
    const conflicts: string[] = [];
    for (const job of enqueueableJobs) {
      // Se renombra lo que se ve en la casilla: lo propuesto por TMDB, lo
      // escrito a mano, o el nombre que la app muestra por defecto.
      const raw = (tmdbPreviewMap[job.id] ?? job.outputName).trim();
      if (!raw) continue;
      const newName = /\.[^.]+$/.test(raw) ? raw : raw + '.mkv';
      if (newName.toLowerCase() === job.fileName.toLowerCase()) continue;
      try {
        const res = await invoke<string>('rename_file', { path: job.filePath, newName });
        const base = res.replace(/\\/g, '/').split('/').pop() || newName;
        setJobs(prev => prev.map(j => j.id === job.id ? { ...j, filePath: res, fileName: base, outputName: newName } : j));
        renamed++;
      } catch (err) {
        conflicts.push(`${job.fileName}: ${typeof err === 'string' ? err : (err as any)?.message || String(err)}`);
      }
    }
    setJobs(prev => prev.map(j => (tmdbPreviewMap[j.id] ? { ...j, outputName: tmdbPreviewMap[j.id] } : j)));
    if (conflicts.length) alert(`Renombrados ${renamed}, con conflictos:\n${conflicts.join('\n')}`);
    setShowTmdbModal(false);
  };

  const toggleTrack = (jobId: string, trackType: 'audio'|'subtitle', trackIndex: number) => {
    setJobs(prev => prev.map(j => {
      if (j.id === jobId) {
        const field = trackType === 'audio' ? 'selectedAudio' : 'selectedSubtitles';
        const list = j[field];
        const newList = list.includes(trackIndex) ? list.filter(i => i !== trackIndex) : [...list, trackIndex];
        return { ...j, [field]: newList };
      }
      return j;
    }));
  };

  const togglePrefLang = (code: string) => {
    setPrefLangs(prev => prev.includes(code) ? prev.filter(c => c !== code) : [...prev, code]);
  };

  const updateJobOutputName = (jobId: string, name: string) => {
    setJobs(prev => prev.map(j => j.id === jobId ? { ...j, outputName: name } : j));
  };

  const startJob = async (job: Job): Promise<boolean> => {
    if (job.status === 'processing' || job.status === 'completed') return false;
    setJobs(prev => prev.map(j => j.id === job.id ? { ...j, status: 'processing', progress: 0, logs: [] } : j));

    const pathSeparator = job.filePath.includes('\\') ? '\\' : '/';
    let outputPath = outDir ? `${outDir}${pathSeparator}${job.outputName}` : job.filePath.replace(/[^\\/]+$/, job.outputName);
    if (!outputPath.endsWith('.mkv')) outputPath += '.mkv';

    const unlistenProgress = await listen<{ percent: number, timeStr: string, fps: number, etaStr: string, etaSecs: number }>(
      `encoding-progress-${job.id}`,
      (e) => {
        const data = e.payload;
        setJobs(prev => prev.map(j => j.id === job.id ? { ...j, progress: data.percent, timeRemaining: data.timeStr, fps: data.fps, eta: data.etaStr, etaSec: data.etaSecs } : j));
      }
    );

    const unlistenLog = await listen<string>(`encoding-log-${job.id}`, (e) => {
      setJobs(prev => prev.map(j => {
        if (j.id === job.id) {
          const currentLogs = j.logs || [];
          return { ...j, logs: [...currentLogs, e.payload + '\n'].slice(-300) };
        }
        return j;
      }));
    });

    const result = await invoke<{ success: boolean, compressedSize?: number, error?: string, outputPath?: string }>('start_encoding', {
      opts: {
        jobId: job.id,
        totalDuration: job.mediaInfo?.duration ?? 0,
        inputPath: job.filePath,
        outputPath: outputPath,
        hardwareProfile: profile,
        globalQuality: quality,
        selectedAudioIndices: job.selectedAudio,
        selectedSubtitleIndices: job.selectedSubtitles
      }
    });

    unlistenProgress();
    unlistenLog();

    if (result.success) {
      if (isQueueActiveRef.current) {
        queueProcessedCountRef.current++;
      }
      const compSize = result.compressedSize || 0;
      // Si el destino existía, Rust lo renombró a « (2)»: reflejar el nombre real.
      const realName = result.outputPath ? (result.outputPath.replace(/\\/g, '/').split('/').pop() || job.outputName) : job.outputName;
      setJobs(prev => prev.map(j => j.id === job.id ? { ...j, status: 'completed', progress: 100, compressedSize: compSize, outputName: realName } : j));
      
      const origSize = job.originalSize || 0;
      if (origSize > compSize) {
        const saved = origSize - compSize;
        setLifetimeSaved(prev => prev + saved);
      }

      if (moveToTrash) {
        try {
          await invoke('trash_file', { path: job.filePath });
        } catch (err) {
          console.error('Error trashing original file:', err);
        }
      }

      notify("Compresión Exitosa", `Se ha completado: ${job.outputName}`);
      return true;
    } else {
      if (isQueueActiveRef.current) {
        queueProcessedCountRef.current++;
        queueHasErrorsRef.current = true;
      }
      setJobs(prev => prev.map(j => j.id === job.id ? { ...j, status: 'error', error: result.error } : j));
      notify("Error de Compresión", `Fallo en: ${job.outputName}`);
      return false;
    }
  };

  const cancelJob = async (jobId: string) => {
    await invoke('cancel_encoding', { jobId });
  };

  // Reanuda la cola si estaba parada; cancela la cuenta atras de apagado si vuelve a haber trabajo
  const ensureQueueRunning = () => {
    if (countdown !== null) {
      setCountdown(null);
      setCountdownType(null);
    }
    if (!isQueueActiveRef.current) {
      queueProcessedCountRef.current = 0;
      queueHasErrorsRef.current = false;
      setIsQueueActive(true);
    }
  };

  const enqueueJob = (jobId: string) => {
    setJobs(prev => prev.map(j => j.id === jobId && j.status === 'review' ? { ...j, status: 'queued' as const } : j));
    ensureQueueRunning();
  };

  const enqueueAll = () => {
    setJobs(prev => prev.map(j => j.status === 'review' ? { ...j, status: 'queued' as const } : j));
    ensureQueueRunning();
  };

  const startAll = () => {
    if (isQueueActive) return;
    const hasWork = jobs.some(j => j.status === 'review' || j.status === 'queued');
    if (!hasWork) return;
    enqueueAll();
  };

  const stopAll = async () => {
    setIsQueueActive(false);
    processingJobIdRef.current = null;
    queueProcessedCountRef.current = 0;
    queueHasErrorsRef.current = false;

    const activeJob = jobs.find(j => j.status === 'processing');
    if (activeJob) {
      await cancelJob(activeJob.id);
    }
  };

  const clearCompleted = () => {
    setJobs(prev => prev.filter(j => j.status !== 'completed' && j.status !== 'error'));
  };

  const enqueueableJobs = jobs.filter(j => j.status === 'review' || j.status === 'queued');
  const sessionSaved = jobs.reduce((acc, job) => {
    if (job.status === 'completed' && job.originalSize && job.compressedSize && job.originalSize > job.compressedSize) {
      return acc + (job.originalSize - job.compressedSize);
    }
    return acc;
  }, 0);

  return (
    <div className="app-container">
      
      {/* MODAL DE AJUSTES AVANZADOS */}
      {showSettings && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: 'var(--bg-secondary)', padding: '2rem', borderRadius: '12px', width: '500px', maxWidth: '90%', border: '1px solid var(--border)', position: 'relative' }}>
            <button onClick={() => setShowSettings(false)} style={{ position: 'absolute', top: '1rem', right: '1rem', background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}>
              <X size={24} />
            </button>
            <h2 style={{ marginBottom: '1.5rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <Settings2 size={20} /> Ajustes Avanzados
            </h2>
            
            <div className="form-group" style={{ marginBottom: '1.5rem' }}>
              <label><Key size={14}/> TMDB API Key</label>
              <input type="password" value={tmdbKey} onChange={e => setTmdbKey(e.target.value)} placeholder="Introduce tu clave API de TMDB..." />
            </div>

            <div className="form-group">
              <label><Languages size={14}/> Idiomas Preferidos (Auto-selección)</label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', marginTop: '0.5rem' }}>
                {COMMON_LANGS.map(lang => (
                  <label key={lang.code} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.9rem' }}>
                    <input type="checkbox" checked={prefLangs.includes(lang.code)} onChange={() => togglePrefLang(lang.code)} />
                    {lang.label}
                  </label>
                ))}
              </div>
            </div>

            <div className="form-group" style={{ marginTop: '1.5rem', borderTop: '1px solid var(--border)', paddingTop: '1rem' }}>
              <label>🔋 Gestión de Energía (Cola finalizada)</label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '0.5rem' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.9rem', cursor: 'pointer' }}>
                  <input type="checkbox" checked={autoShutdown} onChange={(e) => {
                    setAutoShutdown(e.target.checked);
                    if (e.target.checked) setAutoSleep(false);
                  }} />
                  Apagar el equipo al terminar la cola
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.9rem', cursor: 'pointer' }}>
                  <input type="checkbox" checked={autoSleep} onChange={(e) => {
                    setAutoSleep(e.target.checked);
                    if (e.target.checked) setAutoShutdown(false);
                  }} />
                  Suspender el equipo al terminar la cola
                </label>
              </div>
            </div>

            <div className="form-group" style={{ marginTop: '1.5rem', borderTop: '1px solid var(--border)', paddingTop: '1rem' }}>
              <label>🗑️ Borrado Seguro (Espacio en disco)</label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '0.5rem' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.9rem', cursor: 'pointer' }}>
                  <input type="checkbox" checked={moveToTrash} onChange={(e) => setMoveToTrash(e.target.checked)} />
                  Mover original a la papelera al terminar con éxito
                </label>
              </div>
            </div>

            <div className="form-group" style={{ marginTop: '1.5rem', borderTop: '1px solid var(--border)', paddingTop: '1rem' }}>
              <label><Film size={14}/> Versión y actualizaciones</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginTop: '0.5rem' }}>
                <span style={{ fontSize: '0.9rem' }}>
                  v{appVersion || '…'}
                  {upToDate ? ' — al día' : latestRelease ? ` — disponible ${latestRelease.tag}` : ''}
                </span>
                <button className="btn-secondary" style={{ fontSize: '0.8rem', padding: '0.3rem 0.7rem' }} disabled={checkingUpdate} onClick={() => runUpdateCheck(true)}>
                  {checkingUpdate ? 'Comprobando…' : 'Comprobar ahora'}
                </button>
              </div>
            </div>

            <button className="btn-primary" style={{ width: '100%', marginTop: '2rem' }} onClick={() => setShowSettings(false)}>
              Guardar y Cerrar
            </button>
          </div>
        </div>
      )}

      {/* MODAL TMDB RENOMBRADOR */}
      {showTmdbModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.9)', zIndex: 2000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: 'var(--bg)', padding: '2rem', borderRadius: '12px', width: '900px', height: '80vh', maxWidth: '95%', border: '1px solid var(--border)', position: 'relative', display: 'flex', flexDirection: 'column' }}>
            <button onClick={() => setShowTmdbModal(false)} style={{ position: 'absolute', top: '1rem', right: '1rem', background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}>
              <X size={24} />
            </button>
            <h2 style={{ marginBottom: '1.5rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <Clapperboard size={24} color="var(--accent)" /> Renombrador TMDB Inteligente
            </h2>
            
            <div style={{ display: 'flex', gap: '1rem', marginBottom: '1rem' }}>
              <div style={{ display: 'flex', background: 'var(--bg-secondary)', padding: '0.25rem', borderRadius: '6px', gap: '0.25rem' }}>
                <button 
                  style={{ background: tmdbType === 'tv' ? 'var(--accent)' : 'transparent', color: tmdbType === 'tv' ? 'white' : 'var(--text-muted)', border: 'none', padding: '0.5rem 1rem', borderRadius: '4px', cursor: 'pointer', display: 'flex', gap: '0.5rem', alignItems: 'center' }}
                  onClick={() => { setTmdbType('tv'); setTmdbResults([]); setTmdbPreviewMap({}); setTmdbSelectedId(null); }}
                >
                  <Tv size={16}/> Series
                </button>
                <button 
                  style={{ background: tmdbType === 'movie' ? 'var(--accent)' : 'transparent', color: tmdbType === 'movie' ? 'white' : 'var(--text-muted)', border: 'none', padding: '0.5rem 1rem', borderRadius: '4px', cursor: 'pointer', display: 'flex', gap: '0.5rem', alignItems: 'center' }}
                  onClick={() => { setTmdbType('movie'); setTmdbResults([]); setTmdbPreviewMap({}); setTmdbSelectedId(null); }}
                >
                  <Film size={16}/> Películas
                </button>
              </div>

              <input 
                type="text" 
                placeholder={tmdbType === 'tv' ? "Nombre de la Serie (ej: Breaking Bad)" : "Nombre de la Película (ej: Inception)"} 
                value={tmdbQuery} 
                onChange={e => setTmdbQuery(e.target.value)} 
                onKeyDown={e => e.key === 'Enter' && searchTmdb()}
                style={{ flex: 1 }}
              />
              <button className="btn-primary" onClick={searchTmdb}>
                <Search size={16} /> Buscar
              </button>
            </div>

            <div style={{ display: 'flex', gap: '1rem', flex: 1, minHeight: 0 }}>
              <div style={{ flex: 1, overflowY: 'auto', background: 'var(--bg-secondary)', borderRadius: '6px', padding: '1rem', border: '1px solid var(--border)' }}>
                <h3 style={{ marginBottom: '1rem', fontSize: '1rem', color: 'var(--text-muted)' }}>Resultados de TMDB</h3>
                {tmdbIsLoading && !tmdbSelectedId && <Loader2 className="spin" />}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  {tmdbResults.map(res => (
                    <div 
                      key={res.id} 
                      onClick={() => selectTmdbResult(res)}
                      style={{ 
                        padding: '0.75rem', 
                        background: tmdbSelectedId === res.id ? 'rgba(59, 130, 246, 0.2)' : 'rgba(0,0,0,0.2)', 
                        border: `1px solid ${tmdbSelectedId === res.id ? 'var(--accent)' : 'transparent'}`,
                        borderRadius: '4px', 
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column'
                      }}
                    >
                      <strong>{res.name || res.title}</strong>
                      <small style={{ color: 'var(--text-muted)' }}>{res.first_air_date ? res.first_air_date.substring(0,4) : res.release_date ? res.release_date.substring(0,4) : '?'}</small>
                    </div>
                  ))}
                </div>
              </div>

              <div style={{ flex: 2, overflowY: 'auto', background: 'var(--bg-secondary)', borderRadius: '6px', padding: '1rem', border: '1px solid var(--border)' }}>
                <h3 style={{ marginBottom: '0.25rem', fontSize: '1rem', color: 'var(--text-muted)' }}>Previsualización (Solo Archivos Pendientes)</h3>
                <p style={{ marginBottom: '1rem', fontSize: '0.75rem', color: 'var(--text-muted)' }}>Puedes arrastrar más ficheros o carpetas con la ventana abierta: se añaden aquí con nombre propuesto.</p>
                {tmdbIsLoading && tmdbSelectedId && <Loader2 className="spin" />}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                    {enqueueableJobs.length === 0 && <p style={{color: 'var(--text-muted)'}}>No hay archivos pendientes que renombrar.</p>}
                    {enqueueableJobs.map(job => (
                      <div key={job.id} style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', gap: '1rem', alignItems: 'center', background: 'rgba(0,0,0,0.2)', padding: '0.5rem', borderRadius: '4px' }}>
                        <span style={{ fontSize: '0.85rem', wordBreak: 'break-all', color: 'var(--text-muted)' }}>{job.fileName}</span>
                        <span style={{ color: 'var(--accent)' }}>➡️</span>
                        <input
                          type="text"
                          value={tmdbPreviewMap[job.id] ?? job.outputName}
                          placeholder="Escribe un nombre"
                          onChange={e => setTmdbPreviewMap(prev => ({ ...prev, [job.id]: e.target.value }))}
                          style={{ fontSize: '0.85rem', wordBreak: 'break-all', background: 'rgba(0,0,0,0.3)', border: '1px solid var(--border)', color: 'white', padding: '0.25rem 0.5rem', borderRadius: '4px' }}
                        />
                      </div>
                    ))}
                  </div>
              </div>
            </div>

            <div style={{ marginTop: '1rem', display: 'flex', justifyContent: 'flex-end', gap: '1rem' }}>
              <button className="btn-secondary" onClick={() => setShowTmdbModal(false)}>Cancelar</button>
              <button className="btn-secondary" onClick={applyTmdbPreview} disabled={enqueueableJobs.length === 0 || (!tmdbSelectedId && Object.keys(tmdbPreviewMap).length === 0)} title="Solo cambia el nombre que tendrá el resultado al comprimir; el fichero original no se toca">
                Solo nombre de salida
              </button>
              <button className="btn-primary" onClick={applyTmdbPreviewAndRenameOnDisk} disabled={enqueueableJobs.length === 0} title="Renombra los ficheros en su carpeta, sin comprimir, y fija el nombre de salida">
                <FileText size={16} /> Aplicar y renombrar en disco
              </button>
            </div>
          </div>
        </div>
      )}

      <aside className="sidebar">
        <div className="sidebar-header">
          <Settings2 className="icon-header" />
          <h2>Ajustes Básicos</h2>
        </div>
        
        <div className="form-group">
          <label>Perfil Hardware</label>
          <select value={profile} onChange={e => setProfile(e.target.value)}>
            <option value="hevc_qsv">Intel QSV (Rápido)</option>
            <option value="hevc_nvenc">Nvidia NVENC</option>
            <option value="hevc_amf">AMD AMF</option>
            <option value="hevc_videotoolbox">Apple Mac (VideoToolbox)</option>
            <option value="libx265">CPU (Básico)</option>
          </select>
        </div>

        <div className="form-group">
          <label>Calidad Global (CRF)</label>
          <select value={quality} onChange={e => setQuality(e.target.value)}>
            <option value="20">20 (Alta Calidad, Mayor Tamaño)</option>
            <option value="22">22 (Balanceado)</option>
            <option value="24">24 (Compresión Media)</option>
            <option value="26">26 (Mayor Compresión)</option>
            <option value="28">28 (Alta Compresión)</option>
            <option value="30">30 (Máxima Compresión, Menor Tamaño)</option>
          </select>
        </div>

        <div className="form-group">
          <label>Directorio de Salida</label>
          <button className="btn-secondary" onClick={handleSelectOutDir}>
            <FolderDown size={16} /> {outDir ? 'Cambiar Carpeta' : 'Misma Carpeta'}
          </button>
          <small>{outDir ? outDir : 'Misma carpeta del original.'}</small>
        </div>

        <button className="btn-secondary" style={{ marginTop: '0.5rem', width: '100%' }} onClick={() => setShowSettings(true)}>
          <Settings2 size={16} /> Ajustes Avanzados
        </button>

        <hr style={{ borderColor: 'var(--border)', margin: '1rem 0' }} />

        <button 
          className="btn-secondary" 
          onClick={() => setShowTmdbModal(true)} 
          style={{ width: '100%', justifyContent: 'center', background: 'rgba(59, 130, 246, 0.1)', borderColor: 'var(--accent)' }}
        >
          <Clapperboard size={18} color="var(--accent)" /> Renombrador TMDB
        </button>

        <div className="form-group" style={{ marginTop: '1.5rem', borderTop: '1px solid var(--border)', paddingTop: '1.5rem' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.9rem', color: 'var(--text-muted)' }}>
            <HardDrive size={14} color="var(--accent)" /> Espacio Ahorrado
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', marginTop: '0.75rem' }}>
            <div style={{ background: 'rgba(0,0,0,0.3)', padding: '0.6rem 0.4rem', borderRadius: '6px', textAlign: 'center', border: '1px solid var(--border)' }}>
              <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>En esta sesión</div>
              <div style={{ fontSize: '1rem', fontWeight: 'bold', color: 'var(--accent)', marginTop: '0.25rem' }}>{formatBytes(sessionSaved)}</div>
            </div>
            <div style={{ background: 'rgba(0,0,0,0.3)', padding: '0.6rem 0.4rem', borderRadius: '6px', textAlign: 'center', border: '1px solid var(--border)', position: 'relative' }}>
              <button 
                onClick={() => {
                  if (confirm('¿Seguro que quieres reiniciar el contador histórico?')) {
                    setLifetimeSaved(0);
                  }
                }}
                style={{ position: 'absolute', top: '2px', right: '4px', background: 'transparent', border: 'none', color: 'var(--error)', cursor: 'pointer', fontSize: '0.65rem', padding: '2px' }}
                title="Reiniciar total histórico"
              >
                🔄
              </button>
              <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>En total</div>
              <div style={{ fontSize: '1rem', fontWeight: 'bold', color: '#10b981', marginTop: '0.25rem' }}>{formatBytes(lifetimeSaved)}</div>
            </div>
          </div>
        </div>

        <div style={{ marginTop: 'auto' }}>
          {isQueueActive ? (
            <button 
              className="btn-primary" 
              style={{ width: '100%', justifyContent: 'center', padding: '1rem', background: '#ef4444', borderColor: '#ef4444' }} 
              onClick={stopAll}
            >
              <XCircle size={20} /> Detener Cola
            </button>
          ) : (
            <button 
              className="btn-primary" 
              style={{ width: '100%', justifyContent: 'center', padding: '1rem' }} 
              onClick={startAll}
              disabled={!jobs.some(j => j.status === 'review' || j.status === 'queued')}
            >
              <Play size={20} /> Comprimir Todo
            </button>
          )}
        </div>
      </aside>

      <main className="main-content">
        <div className="header-area">
          <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
            <img src={logo} alt="SinCracK Logo" style={{ height: '48px', objectFit: 'contain' }} />
            <h1>Video Compressor</h1>
            <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem', alignSelf: 'flex-end', paddingBottom: '0.3rem' }}>
              v{appVersion}{upToDate ? ' · al día' : ''}
            </span>
            {latestRelease && (
              <button
                className="btn-secondary"
                style={{ fontSize: '0.75rem', padding: '0.3rem 0.7rem', borderColor: '#f59e0b', color: '#fbbf24' }}
                title={`Tiene la ${appVersion}. ${latestRelease.tag}: descargar e instalar (o abrir la Release en el navegador)`}
                disabled={installing}
                onClick={() => installUpdate(latestRelease.tag, latestRelease.url)}
              >
                {installing ? <><Loader2 size={14} className="spin" /> Instalando…</> : <><Film size={14} /> {latestRelease.tag} disponible</>}
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: '1rem' }}>
            {jobs.some(j => j.status === 'review') && (
              <button className="btn-secondary" onClick={enqueueAll}>
                <ListChecks size={16} /> Encolar todos ({jobs.filter(j => j.status === 'review').length})
              </button>
            )}
            {jobs.some(j => j.status === 'completed' || j.status === 'error') && (
              <button className="btn-secondary" onClick={clearCompleted}>
                Limpiar Finalizados/Errores
              </button>
            )}
            <button className="btn-primary" onClick={handleAddFiles}>
              <Video size={16} /> Añadir Archivos
            </button>
          </div>
        </div>

        {jobs.length === 0 ? (
          <div className="dropzone" onClick={handleAddFiles}>
            <Video size={48} className="drop-icon" />
            <p>Haz clic para añadir archivos o arrástralos aquí</p>
          </div>
        ) : (
          <>
            {jobs.some(j => j.status === 'processing' || j.status === 'completed' || j.status === 'error' || j.status === 'queued') && (() => {
              const queueJobs = jobs.filter(j => j.status !== 'probing' && j.status !== 'review');
              const totalCount = queueJobs.length;
              const completedCount = queueJobs.filter(j => j.status === 'completed').length;
              const errorCount = queueJobs.filter(j => j.status === 'error').length;
              const overallProgress = totalCount > 0 ? Math.round(queueJobs.reduce((acc, j) => acc + j.progress, 0) / totalCount) : 0;
              const etaTotal = queueJobs.filter(j => j.status === 'processing').reduce((a, j) => a + (j.etaSec ?? 0), 0);
              const enCola = queueJobs.filter(j => j.status === 'queued').length;
              const isProcessing = jobs.some(j => j.status === 'processing');
              
              return (
                <div style={{ background: 'var(--panel-bg)', border: '1px solid var(--border)', borderRadius: '12px', padding: '1.25rem', marginBottom: '1.5rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span style={{ background: isProcessing ? 'var(--accent)' : '#10b981', color: 'white', padding: '3px 8px', borderRadius: '4px', fontSize: '0.7rem', fontWeight: 'bold', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                        {isProcessing ? 'Cola en Proceso' : 'Cola Finalizada'}
                      </span>
                      <strong style={{ fontSize: '0.9rem' }}>
                        {completedCount} de {totalCount} completados {errorCount > 0 ? `(${errorCount} con errores)` : ''}{etaTotal > 0 ? ` · quedan ~${fmtDur(etaTotal)}${enCola > 0 ? ` (+${enCola} en cola)` : ''}` : ''}
                      </strong>
                    </div>
                    <span style={{ fontSize: '0.9rem', color: isProcessing ? 'var(--accent)' : '#10b981', fontWeight: 'bold' }}>
                      Progreso General: {overallProgress}%
                    </span>
                  </div>
                  <div style={{ height: '0.6rem', background: 'var(--bg-color)', borderRadius: '999px', overflow: 'hidden' }}>
                    <div style={{ height: '100%', background: isProcessing ? 'var(--accent)' : '#10b981', width: `${overallProgress}%`, transition: 'width 0.3s ease' }}></div>
                  </div>
                </div>
              );
            })()}

            <div className="job-list">
            {jobs.map((job, jobIndex) => (
              <div key={job.id} className="job-item"
                draggable={dragArmedId === job.id}
                onDragStart={(e) => { setDragJobId(job.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', job.id); }}
                onDragOver={(e) => { if (dragJobId && dragJobId !== job.id) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } }}
                onDragEnter={() => { if (dragJobId && dragJobId !== job.id) moveJobTo(dragJobId, jobIndex); }}
                onDrop={(e) => { e.preventDefault(); setDragJobId(null); setDragArmedId(null); }}
                onDragEnd={() => { setDragJobId(null); setDragArmedId(null); }}
                style={dragJobId === job.id ? { outline: '2px dashed var(--accent)', opacity: 0.55 } : undefined}
              >
                <div className="job-header">
                  {(job.status === 'review' || job.status === 'queued' || job.status === 'error') && jobs.length > 1 && (
                    <span
                      onMouseDown={() => setDragArmedId(job.id)}
                      onMouseUp={() => setDragArmedId(null)}
                      style={{ cursor: 'grab', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', padding: '0 0.4rem 0 0' }}
                      title="Arrastra para reordenar la cola"
                    >
                      <GripVertical size={16} />
                    </span>
                  )}
                  <div className="job-info">
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', flex: 1, width: '100%' }}>
                      <span className="job-name" style={{ color: 'var(--text-muted)' }}>Original: {job.fileName}</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        {(job.status === 'review' || job.status === 'queued') ? (
                          <>
                            <Edit3 size={14} color="var(--accent)" style={{ flexShrink: 0 }} />
                            <input 
                              type="text" 
                              value={job.outputName} 
                              onChange={e => updateJobOutputName(job.id, e.target.value)}
                              style={{ background: 'rgba(0,0,0,0.2)', border: '1px solid var(--border)', color: 'white', padding: '0.25rem 0.5rem', borderRadius: '4px', flex: '1 1 auto', minWidth: 0, maxWidth: '400px' }} 
                            />
                          </>
                        ) : (
                          <span className="job-name" style={{ flex: '1 1 auto' }}>Salida: {job.outputName}</span>
                        )}
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', justifyContent: 'flex-end', marginLeft: 'auto', flexShrink: 0 }}>
                      {job.status === 'completed' && job.originalSize && job.compressedSize && job.originalSize > job.compressedSize && (() => {
                        const savedBytes = job.originalSize - job.compressedSize;
                        const savedPercent = Math.round((savedBytes / job.originalSize) * 100);
                        return (
                          <span style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#10b981', border: '1px solid rgba(16, 185, 129, 0.3)', padding: '4px 8px', borderRadius: '4px', fontSize: '0.8rem', fontWeight: 'bold' }}>
                            -{formatBytes(savedBytes)} (-{savedPercent}%)
                          </span>
                        );
                      })()}
                      {(job.status === 'processing' || job.status === 'completed' || job.status === 'error') && (
                        <button 
                          className="btn-secondary" 
                          style={{ padding: '4px 8px', display: 'flex', alignItems: 'center', gap: '0.25rem', borderColor: 'var(--border)' }}
                          onClick={() => setViewingLogsJobId(job.id)}
                        >
                          <Terminal size={14} /> Logs
                        </button>
                      )}
                      {job.status === 'review' && (
                        <button className="btn-primary" style={{ padding: '4px 10px', display: 'flex', alignItems: 'center', gap: '0.35rem', whiteSpace: 'nowrap' }} onClick={() => enqueueJob(job.id)}>
                          <ListChecks size={14} /> Añadir a la cola
                        </button>
                      )}
                      {(job.status === 'review' || job.status === 'queued') && job.outputName !== job.fileName && (
                        <button className="btn-secondary" style={{ padding: '4px 8px', display: 'flex', alignItems: 'center', gap: '0.25rem' }} onClick={() => renameInPlace(job.id)} title="Renombrar el archivo original en su carpeta, sin comprimir">
                          <FileText size={14} /> Renombrar
                        </button>
                      )}
                      {(job.status === 'review' || job.status === 'queued' || job.status === 'error') && jobs.length > 1 && (
                        <span style={{ display: 'flex', alignItems: 'center' }} title="Mover en la cola">
                          <button onClick={() => moveJob(job.id, -1)} disabled={!canMoveJob(job.id, -1)} style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', display: 'flex', alignItems: 'center', opacity: canMoveJob(job.id, -1) ? 1 : 0.3 }}>
                            <ChevronUp size={16} />
                          </button>
                          <button onClick={() => moveJob(job.id, 1)} disabled={!canMoveJob(job.id, 1)} style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', display: 'flex', alignItems: 'center', opacity: canMoveJob(job.id, 1) ? 1 : 0.3 }}>
                            <ChevronDown size={16} />
                          </button>
                        </span>
                      )}
                      {(job.status === 'probing' || job.status === 'review' || job.status === 'queued') && (
                        <button onClick={() => removeJob(job.id)} style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', display: 'flex', alignItems: 'center' }}>
                          <Trash2 size={16} />
                        </button>
                      )}
                      {job.status === 'processing' && (
                        <button className="btn-secondary" style={{ padding: '4px 8px', borderColor: 'var(--error)' }} onClick={() => cancelJob(job.id)}>
                          <XCircle size={14} color="var(--error)" /> Cancelar
                        </button>
                      )}
                      {job.note && (
                        <span style={{ background: 'rgba(245,158,11,0.15)', color: '#f59e0b', border: '1px solid rgba(245,158,11,0.35)', padding: '4px 8px', borderRadius: '4px', fontSize: '0.75rem', fontWeight: 'bold' }} title="El vídeo ya es HEVC y su nombre sigue el patrón _h265 de esta app">⚠ {job.note}</span>
                      )}
                      <span className={`job-status status-${job.status}`}>
                        {(job.status === 'processing' || job.status === 'probing') && <Loader2 size={14} className="spin" />}
                        {job.status === 'completed' && <CheckCircle2 size={14} />}
                        {job.status === 'error' && <AlertCircle size={14} />}
                        {job.status === 'review' && <Clapperboard size={14} />}
                        {job.status === 'queued' && <ListChecks size={14} />}
                        {STATUS_LABELS[job.status] || job.status.toUpperCase()}
                      </span>
                        </div>
                      </div>
                    </div>
                  </div>
                  {job.status === 'processing' && (
                    <div className="job-progress">
                      <div className="progress-bar">
                        <div className="progress-fill" style={{ width: `${job.progress}%` }}></div>
                      </div>
                      <span className="progress-text">{job.progress}% - {job.timeRemaining}{job.eta ? ` · quedan ${job.eta}` : ''} {job.fps ? `(${job.fps} fps)` : ''}</span>
                    </div>
                  )}
                </div>

                {job.mediaInfo && (job.status === 'review' || job.status === 'queued') && (
                  <div className="job-tracks">
                    <div className="track-section">
                      <strong>Audios:</strong>
                      {job.mediaInfo.tracks.filter(t => t.type === 'audio').map(t => {
                        const dupCount = job.mediaInfo!.tracks.filter(x => x.type === 'audio' && normalizeLang(x.language) === normalizeLang(t.language)).length;
                        return (
                        <label key={t.index} className="track-label">
                          <input type="checkbox" checked={job.selectedAudio.includes(t.index)} onChange={() => toggleTrack(job.id, 'audio', t.index)} />
                          Pista {t.index}: {t.language || 'Desconocido'} ({t.codec}) {t.title ? `- ${t.title}` : ''}{dupCount > 1 && <span style={{ color: '#f59e0b', fontWeight: 'bold' }}> ×{dupCount}</span>}
                        </label>
                        );
                      })}
                    </div>
                    <div className="track-section">
                      <strong>Subtítulos:</strong>
                      {job.mediaInfo.tracks.filter(t => t.type === 'subtitle').map(t => (
                        <label key={t.index} className="track-label">
                          <input type="checkbox" checked={job.selectedSubtitles.includes(t.index)} onChange={() => toggleTrack(job.id, 'subtitle', t.index)} />
                          Pista {t.index}: {t.language || 'Desconocido'} ({t.codec}) {t.title ? `- ${t.title}` : ''}
                        </label>
                      ))}
                    </div>
                  </div>
                )}
                {job.error && (
                  <div className="job-error">{job.error}</div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
      </main>

      {/* MODAL DE LOGS EN VIVO */}
      {viewingLogsJobId && (() => {
        const job = jobs.find(j => j.id === viewingLogsJobId);
        if (!job) return null;
        return (
          <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 3000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div style={{ background: '#090d16', padding: '2rem', borderRadius: '12px', width: '800px', height: '70vh', maxWidth: '95%', border: '1px solid var(--border)', position: 'relative', display: 'flex', flexDirection: 'column' }}>
              <button onClick={() => setViewingLogsJobId(null)} style={{ position: 'absolute', top: '1rem', right: '1rem', background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}>
                <X size={24} />
              </button>
              <h2 style={{ marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#f8fafc' }}>
                <Terminal size={20} color="var(--accent)" /> Logs de FFmpeg: {job.outputName}
              </h2>
              <div 
                id="logs-container"
                style={{ 
                  flex: 1, 
                  background: '#030712', 
                  color: '#e2e8f0', 
                  padding: '1rem', 
                  borderRadius: '6px', 
                  fontFamily: 'monospace', 
                  fontSize: '0.85rem', 
                  overflowY: 'auto', 
                  whiteSpace: 'pre-wrap', 
                  border: '1px solid #1f2937' 
                }}
              >
                {job.logs && job.logs.length > 0 ? (
                  job.logs.join('')
                ) : (
                  <span style={{ color: 'var(--text-muted)' }}>Esperando salida de FFmpeg...</span>
                )}
              </div>
              <div style={{ marginTop: '1rem', display: 'flex', justifyContent: 'flex-end', gap: '1rem' }}>
                <button 
                  className="btn-secondary"
                  onClick={() => {
                    const text = job.logs ? job.logs.join('') : '';
                    navigator.clipboard.writeText(text);
                    alert('¡Logs copiados al portapapeles!');
                  }}
                  disabled={!job.logs || job.logs.length === 0}
                >
                  Copiar Logs
                </button>
                <button className="btn-primary" onClick={() => setViewingLogsJobId(null)}>Cerrar</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* OVERLAY DE CUENTA ATRÁS PARA APAGADO/SUSPENSIÓN */}
      {countdown !== null && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(9, 13, 22, 0.95)', zIndex: 4000, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: '#f8fafc' }}>
          <div style={{ background: '#111827', padding: '3rem', borderRadius: '16px', border: '1px solid #1f2937', textAlign: 'center', maxWidth: '500px', width: '90%', boxShadow: '0 25px 50px -12px rgba(0,0,0,0.5)' }}>
            <div style={{ fontSize: '5rem', fontWeight: 'bold', color: 'var(--accent)', marginBottom: '1.5rem', fontFamily: 'monospace' }}>
              {countdown}
            </div>
            <h2 style={{ fontSize: '1.5rem', marginBottom: '1rem' }}>
              {countdownType === 'shutdown' ? 'Apagando el Equipo' : 'Suspendiendo el Equipo'}
            </h2>
            <p style={{ color: 'var(--text-muted)', marginBottom: '2rem', fontSize: '0.95rem' }}>
              SinCracK Video Compressor ha completado todas las tareas de codificación. El sistema se {countdownType === 'shutdown' ? 'apagará' : 'suspenderá'} automáticamente para ahorrar energía.
            </p>
            <button 
              className="btn-primary" 
              style={{ background: '#ef4444', color: 'white', padding: '1rem 2rem', fontSize: '1.1rem', width: '100%', borderRadius: '8px' }}
              onClick={() => {
                setCountdown(null);
                setCountdownType(null);
              }}
            >
              CANCELAR ACCIÓN
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export default App
