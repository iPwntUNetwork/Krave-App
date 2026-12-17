import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, getRuntimeConfig } from './api';

function stopTracks(tracks = []) {
  tracks.forEach((track) => { try { track.stop(); } catch { /* already stopped */ } });
}

function VideoSurface({ track, muted = false, label }) {
  const videoRef = useRef(null);
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !track) return undefined;
    track.attach(video);
    video.muted = muted;
    video.playsInline = true;
    video.autoplay = true;
    video.play().catch(() => {});
    return () => { try { track.detach(video); } catch { /* track already detached */ } };
  }, [track, muted]);
  return <video className="live-video" ref={videoRef} autoPlay playsInline muted={muted} aria-label={label} />;
}

function LiveRoom({ session, localTracks, onHostEnd, onLeave, onFailure }) {
  const [videoTrack, setVideoTrack] = useState(null);
  const [connected, setConnected] = useState(false);
  const [connectionError, setConnectionError] = useState('');
  const [viewerCount, setViewerCount] = useState(0);
  const [micEnabled, setMicEnabled] = useState(true);
  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [reported, setReported] = useState(false);
  const audioRef = useRef(null);
  const failureRef = useRef(onFailure);
  failureRef.current = onFailure;
  const isHost = session.role === 'host';

  useEffect(() => {
    let cancelled = false;
    let room = null;
    const audioElements = new Set();
    (async () => {
      try {
        const { Room, RoomEvent, Track } = await import('livekit-client');
        if (cancelled) return;
        room = new Room({ adaptiveStream: true, dynacast: true });
        const updateViewerCount = () => setViewerCount(Math.max(0, room.remoteParticipants.size - (isHost ? 0 : 1)));
        const onTrackSubscribed = (track) => {
          if (track.kind === Track.Kind.Video) setVideoTrack(track);
          if (track.kind === Track.Kind.Audio) {
            const element = track.attach();
            element.autoplay = true;
            element.playsInline = true;
            element.dataset.liveAudio = 'true';
            audioRef.current?.appendChild(element);
            audioElements.add(element);
            element.play().catch(() => {});
          }
        };
        const onTrackUnsubscribed = (track) => {
          if (track.kind === Track.Kind.Video) setVideoTrack((current) => current === track ? null : current);
          for (const element of track.detach()) {
            audioElements.delete(element);
            element.remove();
          }
        };
        room.on(RoomEvent.TrackSubscribed, onTrackSubscribed);
        room.on(RoomEvent.TrackUnsubscribed, onTrackUnsubscribed);
        room.on(RoomEvent.ParticipantConnected, updateViewerCount);
        room.on(RoomEvent.ParticipantDisconnected, updateViewerCount);
        await room.connect(session.livekitUrl, session.token);
        if (cancelled) return;
        if (isHost) {
          const camera = localTracks.find((track) => track.kind === Track.Kind.Video);
          const microphone = localTracks.find((track) => track.kind === Track.Kind.Audio);
          for (const track of localTracks) {
            await room.localParticipant.publishTrack(track, {
              source: track.kind === Track.Kind.Video ? Track.Source.Camera : Track.Source.Microphone,
            });
          }
          if (camera) setVideoTrack(camera);
          setCameraEnabled(Boolean(camera));
          setMicEnabled(Boolean(microphone));
        }
        setConnected(true);
        updateViewerCount();
      } catch (error) {
        if (cancelled) return;
        const message = error?.message || 'Could not connect to the live room.';
        setConnectionError(message);
        failureRef.current?.(message);
      }
    })();

    return () => {
      cancelled = true;
      room?.removeAllListeners();
      room?.disconnect();
      for (const element of audioElements) element.remove();
    };
  }, [session.id, session.livekitUrl, session.token, isHost, localTracks]);

  const toggleCamera = async () => {
    const camera = localTracks.find((track) => track.kind === 'video');
    if (!camera) return;
    try {
      if (cameraEnabled) await camera.mute();
      else await camera.unmute();
      setCameraEnabled(!cameraEnabled);
    } catch (error) { setConnectionError(error?.message || 'Could not change camera state.'); }
  };

  const toggleMicrophone = async () => {
    const microphone = localTracks.find((track) => track.kind === 'audio');
    if (!microphone) return;
    try {
      if (micEnabled) await microphone.mute();
      else await microphone.unmute();
      setMicEnabled(!micEnabled);
    } catch (error) { setConnectionError(error?.message || 'Could not change microphone state.'); }
  };

  const reportStream = async () => {
    if (!window.confirm('Report this live stream to KRAVE moderators?')) return;
    try {
      await api.reportLive(session.id, 'other', 'Viewer reported this live stream.');
      setReported(true);
    } catch (error) { setConnectionError(error.message || 'Could not submit the report.'); }
  };

  const blockHost = async () => {
    if (!window.confirm(`Block ${session.hostName}? You will no longer see each other in KRAVE.`)) return;
    try { await api.block(session.hostId); onLeave(); }
    catch (error) { setConnectionError(error.message || 'Could not block this member.'); }
  };

  return (
    <section className="live-room-card" aria-label={isHost ? 'Your live broadcast' : `Live stream from ${session.hostName}`}>
      <header className="live-room-header">
        <div><span className="live-indicator"><i /> LIVE</span><h2>{session.title || (isHost ? 'Your live' : `${session.hostName} is live`)}</h2>{!isHost && <p>Hosted by {session.hostName}</p>}</div>
        {!isHost && <button className="live-report-button" onClick={reportStream} disabled={reported}>{reported ? 'Reported' : 'Report'}</button>}
      </header>
      <div className="live-video-frame">
        {videoTrack ? <VideoSurface track={videoTrack} muted={isHost} label={isHost ? 'Your camera preview' : `Live video from ${session.hostName}`} /> : (
          <div className="live-video-placeholder">{connectionError ? 'Stream connection ended' : connected ? 'Waiting for the host video…' : 'Connecting to the live stream…'}</div>
        )}
        <div ref={audioRef} className="live-audio-output" aria-hidden="true" />
      </div>
      <div className="live-room-status">
        <span>{connected ? (isHost ? `${viewerCount} watching` : 'You’re watching live') : connectionError || 'Connecting…'}</span>
        <span>Live video is not recorded by KRAVE.</span>
      </div>
      {isHost ? (
        <div className="live-controls">
          <button type="button" className="btn-ghost" onClick={toggleMicrophone} disabled={!connected}>{micEnabled ? 'Mute mic' : 'Unmute mic'}</button>
          <button type="button" className="btn-ghost" onClick={toggleCamera} disabled={!connected}>{cameraEnabled ? 'Turn camera off' : 'Turn camera on'}</button>
          <button type="button" className="btn-danger" onClick={onHostEnd}>End live</button>
        </div>
      ) : <div className="live-controls"><button type="button" className="btn-ghost" onClick={onLeave}>Leave live</button><button type="button" className="btn-ghost" onClick={blockHost}>Block host</button></div>}
    </section>
  );
}

export default function LiveScreen({ onLiveStatusChange }) {
  const [enabled, setEnabled] = useState(false);
  const [sessions, setSessions] = useState([]);
  const [active, setActive] = useState(null);
  const [title, setTitle] = useState('');
  const [broadcastConsent, setBroadcastConsent] = useState(false);
  const [previewTracks, setPreviewTracks] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const previewRef = useRef([]);
  previewRef.current = previewTracks;

  const loadSessions = useCallback(async () => {
    try {
      const result = await api.liveSessions();
      setEnabled(result.enabled === true);
      setSessions(result.sessions || []);
    } catch (loadError) {
      setError(loadError.message || 'Could not load live streams.');
    }
  }, []);

  useEffect(() => {
    getRuntimeConfig().then((config) => setEnabled(config.liveEnabled === true));
    loadSessions();
    const timer = setInterval(loadSessions, 15_000);
    return () => clearInterval(timer);
  }, [loadSessions]);

  useEffect(() => () => stopTracks(previewRef.current), []);
  useEffect(() => { onLiveStatusChange?.(active?.role === 'host'); }, [active?.role, onLiveStatusChange]);

  const releasePreview = () => {
    stopTracks(previewTracks);
    previewRef.current = [];
    setPreviewTracks([]);
  };

  const preparePreview = async () => {
    setBusy(true);
    setError('');
    try {
      const { createLocalTracks, VideoPresets } = await import('livekit-client');
      const tracks = await createLocalTracks({ audio: true, video: { facingMode: 'user', resolution: VideoPresets.h720 } });
      setPreviewTracks(tracks);
      previewRef.current = tracks;
    } catch (cameraError) {
      setError(cameraError?.name === 'NotAllowedError'
        ? 'Camera or microphone access was denied. Allow access in your browser settings and try again.'
        : cameraError?.message || 'Could not access your camera and microphone.');
    }
    setBusy(false);
  };

  const startBroadcast = async () => {
    setBusy(true);
    setError('');
    try {
      const session = await api.startLive(title.trim(), broadcastConsent);
      setActive(session);
      previewRef.current = session.role === 'host' ? previewTracks : [];
    } catch (startError) {
      setError(startError.message || 'Could not start the live broadcast.');
    }
    setBusy(false);
  };

  const joinBroadcast = async (id) => {
    setBusy(true);
    setError('');
    try { setActive(await api.joinLive(id)); }
    catch (joinError) { setError(joinError.message || 'This stream could not be joined.'); await loadSessions(); }
    setBusy(false);
  };

  const finishHostBroadcast = async () => {
    if (!active || !window.confirm('End your live broadcast now?')) return;
    setBusy(true);
    try {
      await api.endLive(active.id);
      setActive(null);
      releasePreview();
      setBroadcastConsent(false);
      setTitle('');
      await loadSessions();
    } catch (endError) { setError(endError.message || 'Could not end the live broadcast. Try again.'); }
    setBusy(false);
  };

  const handleRoomFailure = async (message) => {
    setError(message);
    if (active?.role === 'host') await api.endLive(active.id).catch(() => {});
    setActive(null);
    releasePreview();
    await loadSessions();
  };

  const leaveViewerRoom = () => setActive(null);

  const cancelPreview = () => {
    releasePreview();
    setTitle('');
    setBroadcastConsent(false);
    setError('');
  };

  if (active) {
    return <div className="live-page"><LiveRoom key={active.id} session={active} localTracks={active.role === 'host' ? previewTracks : []} onHostEnd={finishHostBroadcast} onLeave={leaveViewerRoom} onFailure={handleRoomFailure} />{error && <div className="error live-error" role="alert">{error}</div>}</div>;
  }

  return (
    <div className="live-page">
      <div className="live-page-heading"><div><span className="live-eyebrow">KRAVE LIVE</span><h1>Live streams</h1><p>Watch members broadcasting live. Hosts are the only people who can send video or audio.</p></div></div>
      {error && <div className="error live-error" role="alert">{error}</div>}
      {!enabled ? (
        <section className="live-empty"><strong>Live streaming is being set up</strong><p>Broadcasting will appear here when KRAVE’s live service is configured.</p></section>
      ) : (
        <>
          <section className="live-host-card">
            <h2>Start a broadcast</h2>
            <p>Camera and microphone are off until you grant access. Preview first, then choose when to go live.</p>
            <label>Stream title <input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={80} placeholder="What are you streaming? (optional)" disabled={busy} /></label>
            {previewTracks.length ? (
              <>
                <div className="live-video-frame preview"><VideoSurface track={previewTracks.find((track) => track.kind === 'video')} muted label="Private camera preview before going live" /></div>
                <p className="live-safety-note">This is a private preview. Your broadcast won’t start until you press Go live. KRAVE does not record broadcasts by default, but viewers may capture what they see or hear.</p>
                <label className="live-consent-check"><input type="checkbox" checked={broadcastConsent} onChange={(event) => setBroadcastConsent(event.target.checked)} disabled={busy} /><span>I’ll only broadcast myself or people who clearly agree to be on camera, and I understand viewers may capture the stream.</span></label>
                <div className="live-controls"><button type="button" className="btn-primary" onClick={startBroadcast} disabled={busy || !broadcastConsent}>{busy ? 'Starting…' : 'Go live'}</button><button type="button" className="btn-ghost" onClick={cancelPreview} disabled={busy}>Cancel preview</button></div>
              </>
            ) : (
              <button type="button" className="btn-primary btn-block" onClick={preparePreview} disabled={busy}>{busy ? 'Opening camera…' : 'Preview camera and mic'}</button>
            )}
          </section>
          <section className="live-list-section">
            <div className="live-list-heading"><h2>Live now</h2><button type="button" className="btn-ghost btn-small" onClick={loadSessions}>Refresh</button></div>
            {sessions.length ? <div className="live-session-list">{sessions.map((session) => (
              <article className="live-session-card" key={session.id}>
                <span className="live-indicator"><i /> LIVE</span>
                <h3>{session.title || `${session.hostName} is live`}</h3>
                <p>Hosted by <strong>{session.hostName}</strong> · {session.viewerCount} watching</p>
                <button type="button" className="btn-primary btn-block" onClick={() => joinBroadcast(session.id)} disabled={busy}>{busy ? 'Joining…' : 'Watch live'}</button>
              </article>
            ))}</div> : <div className="live-empty"><strong>No one is live right now</strong><p>Check back later, or start a broadcast of your own.</p></div>}
          </section>
        </>
      )}
    </div>
  );
}
