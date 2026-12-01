import { useEffect, useRef, useState } from 'react';
import { discardVisitorSpeech, generateVisitorSpeech } from './visitorApi';
import LoadingDots from './LoadingDots';
import playIcon from './player-play.svg';
import pauseIcon from './player-pause.svg';
import replayIcon from './player-replay.svg';

const preparing = { state: 'loading', elapsed: 0, duration: 0 };
const idle = { ...preparing, state: 'idle' };
const controls = {
  playing: [pauseIcon, '일시정지'],
  paused: [playIcon, '이어 듣기'],
  ended: [replayIcon, '처음부터 다시 재생'],
  failed: [replayIcon, '음성 준비 다시 시도'],
};

function formatTime(seconds) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}

function releasePlayback(playback) {
  if (!playback) return;
  playback.controller.abort();
  playback.audio?.pause();
  if (playback.url) URL.revokeObjectURL(playback.url);
}

export default function DocentAudio({ text, why, visible }) {
  const [status, setStatus] = useState(idle);
  const playback = useRef(null);
  const visibleNow = useRef(visible);

  useEffect(() => () => {
    releasePlayback(playback.current);
    playback.current = null;
  }, []);

  useEffect(() => {
    visibleNow.current = visible;
    if (!visible) playback.current?.audio?.pause();
  }, [visible]);

  async function play(audio) {
    try {
      await audio.play();
      if (!visibleNow.current) audio.pause();
    } catch (error) {
      if (playback.current?.audio === audio && !audio.error) {
        setStatus((current) => ({ ...current, state: 'paused',
          message: error.name === 'AbortError' ? undefined : '음성을 재생하려면 버튼을 다시 눌러 주세요.' }));
      }
    }
  }

  async function preparePlayback() {
    const current = { controller: new AbortController(), audio: null, url: null };
    playback.current = current;
    const { signal } = current.controller;
    setStatus(preparing);
    try {
      const blob = await generateVisitorSpeech(text, why);
      if (signal.aborted) return;
      const audio = new Audio();
      current.audio = audio;
      current.url = URL.createObjectURL(blob);
      const update = (state) => {
        const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
        setStatus((previous) => ({
          ...previous, state: state ?? previous.state,
          elapsed: state === 'ended' ? duration : audio.currentTime,
          duration, message: state === 'playing' ? undefined : previous.message,
        }));
      };
      audio.addEventListener('loadedmetadata', () => update(), { once: true, signal });
      audio.addEventListener('timeupdate', () => update(), { signal });
      audio.addEventListener('playing', () => update('playing'), { signal });
      audio.addEventListener('pause', () => { if (!audio.ended) update('paused'); }, { signal });
      audio.addEventListener('ended', () => update('ended'), { signal });
      audio.addEventListener('error', () => {
        discardVisitorSpeech(text, why);
        releasePlayback(current);
        playback.current = null;
        setStatus({ ...idle, state: 'failed', message: '음성 파일을 재생할 수 없어요. 다시 준비해 주세요.' });
      }, { signal });
      audio.preload = 'auto';
      audio.src = current.url;
      if (visibleNow.current) await play(audio);
      else update('ready');
    } catch (error) {
      if (signal.aborted) return;
      releasePlayback(current);
      playback.current = null;
      setStatus({ ...idle, state: 'failed',
        message: error instanceof TypeError || error.name === 'TimeoutError'
          ? '음성 서버에 연결할 수 없거나 응답이 늦어지고 있어요.' : error.message });
    }
  }

  async function togglePlayback() {
    if (!playback.current) return preparePlayback();
    const { audio } = playback.current;
    if (!audio) return;
    if (!audio.paused) return audio.pause();
    if (audio.ended) audio.currentTime = 0;
    await play(audio);
  }

  const [icon, label] = controls[status.state] ?? [playIcon, '음성 재생'];
  return <div className="visitor-audio" aria-label="음성 안내">
    <div className="visitor-audio-player">
      <button type="button" disabled={status.state === 'loading'} aria-label={label} onClick={togglePlayback}>
        <img src={icon} alt="" />
      </button>
      <span>{formatTime(status.elapsed)}</span>
      <progress className="visitor-audio-track" value={status.elapsed} max={status.duration || 1} aria-label="음성 재생 진행률" />
      <span>{status.duration ? formatTime(status.duration) : '–:–'}</span>
    </div>
    {status.state === 'loading' && <div role="status" className="visitor-audio-loading visitor-muted">
      <LoadingDots /> 음성을 준비하고 있어요…
    </div>}
    {status.message && <p role="alert" className="visitor-muted">{status.message}</p>}
  </div>;
}
