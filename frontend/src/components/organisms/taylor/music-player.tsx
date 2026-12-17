'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { ChevronDown, Music2, Pause, Play, SkipBack, SkipForward, Volume2, VolumeX } from 'lucide-react';

const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? '';
const KEY = 'minepanel-taylor-music';

type Saved = { paused: boolean; volume: number; time: number; collapsed: boolean; track: string };
const DEFAULTS: Saved = { paused: false, volume: 0.35, time: 0, collapsed: false, track: '' };

function load(): Saved {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return DEFAULTS;
  }
}

const fmt = (s: number) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '0:00');

// "01 - Artist - Song (Taylor's Version) [Official Lyric Video] [id].mp3" -> Artist / Song (Taylor's Version)
function describe(file: string) {
  const name = file
    .replace(/\.mp3$/i, '')
    .replace(/^\d+\s*[-.]\s*/, '')
    .replace(/\s*\[[^\]]*\]/g, '')
    .replace(/\s*\((official|lyric)[^)]*\)/gi, '')
    .trim();
  const split = name.indexOf(' - ');
  return split > 0 ? { artist: name.slice(0, split), title: name.slice(split + 3) } : { artist: '', title: name };
}

export function MusicPlayer() {
  const [tracks, setTracks] = useState<string[]>([]);

  useEffect(() => {
    fetch(`${BASE}/api/music`)
      .then((r) => (r.ok ? r.json() : { tracks: [] }))
      .then((d) => setTracks(Array.isArray(d.tracks) ? d.tracks : []))
      .catch(() => {});
  }, []);

  // No mp3 in the music folder: no player at all
  return tracks.length > 0 ? <Player tracks={tracks} /> : null;
}

function Player({ tracks }: { readonly tracks: string[] }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const saved = useRef<Saved>(DEFAULTS);
  const [initial] = useState(load);
  const [index, setIndex] = useState(() => Math.max(0, tracks.indexOf(initial.track)));
  const [playing, setPlaying] = useState(false);
  const [volume, setVolume] = useState(initial.volume);
  const [collapsed, setCollapsed] = useState(initial.collapsed || (typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches));
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const playOnChange = useRef(false);

  const file = tracks[index];
  const { artist, title } = describe(file);
  const multi = tracks.length > 1;

  const persist = useCallback((patch: Partial<Saved>) => {
    saved.current = { ...saved.current, ...patch };
    try {
      localStorage.setItem(KEY, JSON.stringify(saved.current));
    } catch {}
  }, []);

  // Start-up: restore volume/position and try to play (browsers block sound before a gesture,
  // so otherwise the first click/key/touch starts it, unless the user paused it).
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    saved.current = { ...initial, track: file };
    audio.volume = initial.volume;

    const resume = () => {
      if (initial.track === file && initial.time > 0 && initial.time < audio.duration) audio.currentTime = initial.time;
    };
    if (audio.readyState >= 1) resume();
    else audio.addEventListener('loadedmetadata', resume, { once: true });

    const EVENTS = ['click', 'keydown', 'touchend'] as const;
    const unlock = (): void => {
      if (saved.current.paused) return cleanup();
      audio.play().then(cleanup, () => {});
    };
    const cleanup = () => EVENTS.forEach((e) => window.removeEventListener(e, unlock));
    if (!initial.paused) {
      audio.play().catch(() => EVENTS.forEach((e) => window.addEventListener(e, unlock)));
    }
    if (audio.readyState >= 1) setDuration(audio.duration);

    const save = setInterval(() => {
      if (!audio.paused) persist({ time: audio.currentTime });
    }, 2000);
    const flush = () => persist({ time: audio.currentTime });
    window.addEventListener('pagehide', flush);

    return () => {
      clearInterval(save);
      window.removeEventListener('pagehide', flush);
      cleanup();
    };
    // once per mount: track changes are handled by `go`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The new src is in the DOM by now: start it if the change asked for playback
  useEffect(() => {
    if (!playOnChange.current) return;
    playOnChange.current = false;
    audioRef.current?.play().catch(() => {});
  }, [index]);

  const go = (i: number) => {
    const next = (i + tracks.length) % tracks.length;
    playOnChange.current = true;
    persist({ track: tracks[next], time: 0, paused: false });
    setTime(0);
    setDuration(0);
    setIndex(next);
  };

  const toggle = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      persist({ paused: false });
      audio.play().catch(() => {});
    } else {
      audio.pause();
      persist({ paused: true, time: audio.currentTime });
    }
  };

  const previous = () => (time > 3 ? seek(0) : go(index - 1));

  const changeVolume = (v: number) => {
    if (audioRef.current) audioRef.current.volume = v;
    setVolume(v);
    persist({ volume: v });
  };

  function seek(t: number) {
    if (audioRef.current) audioRef.current.currentTime = t;
    setTime(t);
    persist({ time: t });
  }

  const setCollapsedSaved = (c: boolean) => {
    setCollapsed(c);
    persist({ collapsed: c });
  };

  const muted = volume === 0;

  return (
    <>
      <audio
        ref={audioRef}
        src={`${BASE}/api/music/${encodeURIComponent(file)}`}
        loop={!multi}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => multi && go(index + 1)}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
      />
      {collapsed ? (
        <button
          type="button"
          onClick={() => setCollapsedSaved(false)}
          aria-label="Open music player"
          className="mc-panel fixed! bottom-4 right-4 z-[60] flex size-12 items-center justify-center rounded-full! text-[var(--tp-pink)]"
        >
          <Music2 size={20} className={playing ? 'tp-twinkle' : ''} />
        </button>
      ) : (
        <div className="mc-panel fixed! bottom-4 right-4 z-[60] w-72 max-w-[calc(100vw-2rem)] p-3">
          <div className="flex items-center gap-3">
            <div className="relative size-12 shrink-0 overflow-hidden rounded-xl border border-white/20">
              <Image src="/taylor/1989-tv.webp" alt="" fill sizes="48px" className="object-cover object-bottom" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="mc-serif truncate text-sm text-white" title={title}>
                {title}
              </p>
              <p className="truncate text-xs text-gray-400">
                {[artist, multi ? `${index + 1}/${tracks.length}` : ''].filter(Boolean).join(' · ')}
              </p>
            </div>
            <button type="button" onClick={() => setCollapsedSaved(true)} aria-label="Minimize music player" className="mc-iconbtn size-8 shrink-0">
              <ChevronDown size={16} />
            </button>
          </div>

          <div className="mt-3 flex items-center gap-2 text-[10px] tabular-nums text-gray-400">
            <span>{fmt(time)}</span>
            <input
              type="range"
              min={0}
              max={duration || 1}
              step={1}
              value={Math.min(time, duration || 1)}
              onChange={(e) => seek(Number(e.target.value))}
              aria-label="Seek"
              className="tp-range flex-1"
            />
            <span>{fmt(duration)}</span>
          </div>

          <div className="mt-2 flex items-center gap-2 text-gray-400">
            <button type="button" onClick={() => changeVolume(muted ? 0.35 : 0)} aria-label={muted ? 'Unmute' : 'Mute'} className="hover:text-[var(--tp-pink)]">
              {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={volume}
              onChange={(e) => changeVolume(Number(e.target.value))}
              aria-label="Volume"
              className="tp-range w-20 shrink-0"
            />
            <div className="ml-auto flex items-center gap-1 text-white">
              {multi && (
                <button type="button" onClick={previous} aria-label="Previous track" className="mc-iconbtn size-8">
                  <SkipBack size={16} />
                </button>
              )}
              <button type="button" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'} className="mc-btn mc-btn-emerald size-9 shrink-0 rounded-full! p-0">
                {playing ? <Pause size={16} /> : <Play size={16} className="translate-x-[1px]" />}
              </button>
              {multi && (
                <button type="button" onClick={() => go(index + 1)} aria-label="Next track" className="mc-iconbtn size-8">
                  <SkipForward size={16} />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
