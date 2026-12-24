import React, { useCallback, useEffect, useState } from 'react';
import { api, getProtectedMediaUrl } from './api';

const EMPTY_AI_FORM = { name: '', age: '25', gender: 'Female', city: '', showMe: 'everyone', bio: '', interests: '', operatorNotes: '', replyInstructions: '', active: true };
const EMPTY_AI_SETTINGS = {
  enabled: true, providerType: 'openai-compatible', baseUrl: '', model: '', apiKeyConfigured: false, providerReady: false,
  temperature: 0.8, maxTokens: 160, maxContextMessages: 24, timeoutSeconds: 25,
  firstDelayMinSeconds: 0, firstDelayMaxSeconds: 0, activeDelayMinSeconds: 0, activeDelayMaxSeconds: 0,
  resumedDelayMinSeconds: 0, resumedDelayMaxSeconds: 0,
  runtimeStatus: { state: 'idle', detail: 'No AI reply attempt recorded yet.', updatedAt: null },
};

const JAIL_DURATIONS = [
  { label: '1 hour', value: '1' },
  { label: '24 hours', value: '24' },
  { label: '7 days', value: '168' },
  { label: '30 days', value: '720' },
  { label: 'Custom hours…', value: 'custom' },
  { label: 'Permanent', value: 'permanent' },
];

function formatDate(value) {
  if (!value) return 'Unknown date';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown date' : date.toLocaleString();
}

function reportIsOpen(report) {
  return !Number(report.resolved);
}

function imageFileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!file?.type?.startsWith('image/')) return reject(new Error('Choose an image file.'));
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) return reject(new Error('Could not process this image.'));
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', 0.86));
    };
    image.onerror = () => { URL.revokeObjectURL(objectUrl); reject(new Error('Could not read this image.')); };
    image.src = objectUrl;
  });
}

export default function AdminPanel({ onClose }) {
  const [tab, setTab] = useState('reports');
  const [reports, setReports] = useState([]);
  const [requests, setRequests] = useState([]);
  const [liveSessions, setLiveSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reportFilter, setReportFilter] = useState('open');
  const [duration, setDuration] = useState('24');
  const [customHours, setCustomHours] = useState('12');
  const [searchText, setSearchText] = useState('');
  const [searchedText, setSearchedText] = useState('');
  const [users, setUsers] = useState([]);
  const [searching, setSearching] = useState(false);
  const [directoryLoading, setDirectoryLoading] = useState(false);
  const [directoryMode, setDirectoryMode] = useState(false);
  const [directoryPage, setDirectoryPage] = useState(0);
  const [directoryTotal, setDirectoryTotal] = useState(0);
  const [photosFor, setPhotosFor] = useState(null);
  const [photos, setPhotos] = useState([]);
  const [photosLoading, setPhotosLoading] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState('');
  const [selectedPhotoId, setSelectedPhotoId] = useState(null);
  const [aiAgents, setAiAgents] = useState([]);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiImagesFor, setAiImagesFor] = useState(null);
  const [aiImages, setAiImages] = useState([]);
  const [aiImagesLoading, setAiImagesLoading] = useState(false);
  const [aiImageDraft, setAiImageDraft] = useState({ category: 'normal', description: '', tags: '' });
  const [aiSettings, setAiSettings] = useState(EMPTY_AI_SETTINGS);
  const [aiSettingsLoading, setAiSettingsLoading] = useState(false);
  const [aiSettingsSaving, setAiSettingsSaving] = useState(false);
  const [aiApiKey, setAiApiKey] = useState('');
  const [clearAiApiKey, setClearAiApiKey] = useState(false);
  const [aiForm, setAiForm] = useState(EMPTY_AI_FORM);
  const [editingAiId, setEditingAiId] = useState(null);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event) => { if (event.key === 'Escape') onClose(); };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, []);

  const loadInbox = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [nextReports, nextRequests, nextLiveSessions] = await Promise.all([api.adminReports(), api.adminSupportRequests(), api.adminLiveSessions()]);
      setReports(nextReports);
      setRequests(nextRequests);
      setLiveSessions(nextLiveSessions);
    } catch (err) {
      setError(err.message || 'Could not load moderation data. Try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadInbox(); }, [loadInbox]);

  const loadAllUsers = useCallback(async (page = 1, append = false) => {
    setDirectoryLoading(true);
    setError('');
    try {
      const result = await api.adminAllUsers(page);
      setUsers((current) => append ? [...current, ...result.users] : result.users);
      if (!append) setSelectedUserId('');
      setDirectoryPage(result.page);
      setDirectoryTotal(result.total);
      setSearchedText('');
      setDirectoryMode(true);
    } catch (err) { setError(err.message || 'Could not load all accounts.'); }
    finally { setDirectoryLoading(false); }
  }, []);

  useEffect(() => {
    if (tab === 'accounts' && directoryPage === 0 && !searchedText) loadAllUsers(1);
  }, [tab, directoryPage, searchedText, loadAllUsers]);

  const loadAiAgents = useCallback(async () => {
    setAiLoading(true);
    setAiSettingsLoading(true);
    setError('');
    try {
      const [agents, settings] = await Promise.all([api.adminAiAgents(), api.adminAiSettings()]);
      setAiAgents(agents);
      setAiSettings(settings);
    } catch (err) { setError(err.message || 'Could not load AI settings and profiles.'); }
    finally { setAiLoading(false); setAiSettingsLoading(false); }
  }, []);

  useEffect(() => { if (tab === 'ai') loadAiAgents(); }, [tab, loadAiAgents]);

  const saveAiSettings = async (event) => {
    event.preventDefault();
    setAiSettingsSaving(true);
    setError('');
    setNotice('');
    try {
      const numericFields = [
        'temperature', 'maxTokens', 'maxContextMessages', 'timeoutSeconds',
        'firstDelayMinSeconds', 'firstDelayMaxSeconds', 'activeDelayMinSeconds', 'activeDelayMaxSeconds',
        'resumedDelayMinSeconds', 'resumedDelayMaxSeconds',
      ];
      const payload = { ...aiSettings, apiKey: aiApiKey, clearApiKey: clearAiApiKey };
      for (const key of numericFields) payload[key] = Number(aiSettings[key]);
      const saved = await api.updateAdminAiSettings(payload);
      setAiSettings(saved);
      setAiApiKey('');
      setClearAiApiKey(false);
      setNotice('AI settings saved.');
    } catch (err) { setError(err.message || 'Could not save AI settings.'); }
    finally { setAiSettingsSaving(false); }
  };

  const searchUsers = async (event) => {
    event?.preventDefault();
    const query = searchText.trim();
    if (query.length < 2) {
      setError('Enter at least two characters or a user ID to search.');
      return;
    }
    setSearching(true);
    setError('');
    setDirectoryMode(false);
    setDirectoryPage(0);
    setSelectedUserId('');
    setSearchedText(query);
    try { setUsers(await api.adminUsers(query)); }
    catch (err) { setError(err.message || 'Could not search accounts.'); setUsers([]); }
    finally { setSearching(false); }
  };

  const resetAiForm = () => { setAiForm(EMPTY_AI_FORM); setEditingAiId(null); };

  const editAiAgent = (agent) => {
    setEditingAiId(agent.id);
    setAiForm({
      name: agent.name || '', age: String(agent.age || 25), gender: agent.gender || '', city: agent.city || '',
      showMe: agent.show_me || 'everyone', bio: agent.bio || '', interests: (agent.interests || []).join(', '),
      operatorNotes: agent.operator_notes || '', replyInstructions: agent.reply_instructions || '', active: agent.active,
    });
    setError('');
    setNotice('');
  };

  const saveAiAgent = async (event) => {
    event.preventDefault();
    const payload = {
      ...aiForm,
      age: Number(aiForm.age),
      interests: aiForm.interests.split(',').map((item) => item.trim()).filter(Boolean),
    };
    setBusyKey(`ai:${editingAiId || 'new'}`);
    setError('');
    setNotice('');
    try {
      if (editingAiId) await api.adminUpdateAiAgent(editingAiId, payload);
      else await api.adminCreateAiAgent(payload);
      await loadAiAgents();
      setNotice(editingAiId ? 'AI profile updated.' : 'AI profile account created.');
      resetAiForm();
    } catch (err) { setError(err.message || 'Could not save the AI profile.'); }
    finally { setBusyKey(''); }
  };

  const toggleAiAgent = async (agent) => {
    setBusyKey(`ai-status:${agent.id}`);
    setError('');
    setNotice('');
    try {
      const updated = await api.adminUpdateAiAgent(agent.id, { active: !agent.active });
      setAiAgents((current) => current.map((row) => row.id === agent.id ? updated : row));
      setNotice(updated.active ? 'AI profile is active in discovery.' : 'AI profile paused; it will no longer appear to new viewers.');
    } catch (err) { setError(err.message || 'Could not change the AI profile status.'); }
    finally { setBusyKey(''); }
  };

  const uploadAiPhoto = async (agentId, event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusyKey(`ai-photo:${agentId}`);
    setError('');
    setNotice('');
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Could not read this image.'));
        reader.readAsDataURL(file);
      });
      const updated = await api.adminUploadAiAgentPhoto(agentId, dataUrl);
      setAiAgents((current) => current.map((row) => row.id === agentId ? updated : row));
      setNotice('AI profile photo uploaded.');
    } catch (err) { setError(err.message || 'Could not upload this AI profile photo.'); }
    finally { setBusyKey(''); }
  };

  const toggleAiImageLibrary = async (agentId) => {
    if (aiImagesFor === agentId) {
      setAiImagesFor(null);
      setAiImages([]);
      return;
    }
    setAiImagesFor(agentId);
    setAiImages([]);
    setAiImagesLoading(true);
    setError('');
    try { setAiImages(await api.adminAiAgentImages(agentId)); }
    catch (err) { setError(err.message || 'Could not load this profile’s shareable images.'); }
    finally { setAiImagesLoading(false); }
  };

  const uploadAiLibraryImage = async (agentId, event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusyKey(`ai-library-upload:${agentId}`);
    setError('');
    setNotice('');
    try {
      const dataUrl = await imageFileToDataUrl(file);
      const image = await api.adminUploadAiAgentImage(agentId, { ...aiImageDraft, dataUrl });
      if (aiImagesFor === agentId) setAiImages((current) => [image, ...current]);
      setNotice(`${image.category === 'explicit' ? 'Explicit' : 'Normal'} image added to the share library.`);
    } catch (err) { setError(err.message || 'Could not upload this shareable image.'); }
    finally { setBusyKey(''); }
  };

  const deleteAiLibraryImage = async (agentId, image) => {
    if (!window.confirm(`Remove this ${image.category} shareable image? Already sent chat copies will remain in those conversations.`)) return;
    setBusyKey(`ai-library-delete:${image.id}`);
    setError('');
    setNotice('');
    try {
      await api.adminDeleteAiAgentImage(agentId, image.id);
      setAiImages((current) => current.filter((row) => row.id !== image.id));
      setNotice('Image removed from the share library.');
    } catch (err) { setError(err.message || 'Could not remove this image.'); }
    finally { setBusyKey(''); }
  };

  const removeUserContent = async (user, field) => {
    const label = field === 'name' ? 'display name' : 'About me text';
    const currentValue = field === 'name' ? user.name : user.bio;
    if (currentValue === '[content removed]') return;
    if (!window.confirm(`Remove this member’s ${label}? It will be replaced with “[content removed]”.`)) return;
    setBusyKey(`remove-content:${user.id}:${field}`);
    setError('');
    setNotice('');
    try {
      await api.adminRemoveUserContent(user.id, field);
      setUsers((current) => current.map((row) => row.id === user.id ? { ...row, [field]: '[content removed]' } : row));
      setNotice(`${label} removed.`);
    } catch (err) { setError(err.message || `Could not remove ${label}.`); }
    finally { setBusyKey(''); }
  };

  const togglePhotos = async (userId) => {
    if (photosFor === userId) {
      setPhotosFor(null);
      setPhotos([]);
      setSelectedPhotoId(null);
      return;
    }
    setPhotosFor(userId);
    setPhotos([]);
    setSelectedPhotoId(null);
    setPhotosLoading(true);
    setError('');
    try { setPhotos(await api.adminUserPhotos(userId)); }
    catch (err) { setError(err.message || 'Could not load profile photos.'); }
    finally { setPhotosLoading(false); }
  };

  const removePhoto = async (userId, photo) => {
    if (!window.confirm('Permanently remove this image from the profile?')) return;
    setBusyKey(`photo:${photo.id}`);
    setError('');
    setNotice('');
    try {
      await api.adminDeleteUserPhoto(userId, photo.id);
      const remaining = await api.adminUserPhotos(userId);
      setPhotos(remaining);
      setSelectedPhotoId(null);
      if (photo.is_avatar) {
        const nextAvatar = remaining[0]?.url || '';
        setUsers((current) => current.map((row) => row.id === userId ? { ...row, avatar_url: nextAvatar } : row));
        setAiAgents((current) => current.map((row) => row.id === userId ? { ...row, avatar_url: nextAvatar } : row));
      }
      setNotice('Photo removed from the profile. Cached copies can take time to expire.');
    } catch (err) { setError(err.message || 'Could not remove this photo.'); }
    finally { setBusyKey(''); }
  };

  const suspend = async (user, reason) => {
    if (!user?.id) return;
    const durationValue = duration === 'permanent' ? 'permanent' : duration === 'custom' ? Number(customHours) : Number(duration);
    if (durationValue !== 'permanent' && (!Number.isInteger(durationValue) || durationValue < 1 || durationValue > 24 * 365)) {
      setError('Enter a whole number of suspension hours from 1 to 8760.');
      return;
    }
    const label = durationValue === 'permanent' ? 'permanently' : `for ${durationValue} hour${durationValue === 1 ? '' : 's'}`;
    if (!window.confirm(`Suspend ${user.name || user.email} ${label}? They will be logged out immediately.`)) return;
    setBusyKey(`suspend:${user.id}`);
    setError('');
    setNotice('');
    try {
      const result = await api.adminBan(user.id, durationValue, reason);
      setUsers((current) => current.map((row) => row.id === user.id ? { ...row, is_banned: result.is_banned, ban_until: result.ban_until, ban_reason: result.ban_reason } : row));
      setNotice(`${user.name || 'Account'} suspended ${label}.`);
      await loadInbox();
    } catch (err) { setError(err.message || 'Could not suspend this account.'); }
    finally { setBusyKey(''); }
  };

  const liftSuspension = async (user) => {
    if (!window.confirm(`Lift the suspension for ${user.name || user.email}?`)) return;
    setBusyKey(`unban:${user.id}`);
    setError('');
    setNotice('');
    try {
      await api.adminUnban(user.id);
      setUsers((current) => current.map((row) => row.id === user.id ? { ...row, is_banned: false, ban_until: null, ban_reason: null } : row));
      setNotice(`${user.name || 'Account'} can sign in again.`);
      await loadInbox();
    } catch (err) { setError(err.message || 'Could not lift this suspension.'); }
    finally { setBusyKey(''); }
  };

  const resolveReport = async (report) => {
    setBusyKey(`report:${report.id}`);
    setError('');
    setNotice('');
    try {
      await api.adminResolveReport(report.id);
      setNotice(`Report #${report.id} marked reviewed.`);
      await loadInbox();
    } catch (err) { setError(err.message || 'Could not update this report.'); }
    finally { setBusyKey(''); }
  };

  const resolveRequest = async (request) => {
    setBusyKey(`request:${request.id}`);
    setError('');
    try {
      await api.adminResolveSupportRequest(request.id);
      setNotice('Support request marked reviewed.');
      await loadInbox();
    } catch (err) { setError(err.message || 'Could not update this request.'); }
    finally { setBusyKey(''); }
  };

  const deleteRequest = async (request) => {
    if (!window.confirm('Permanently delete this support request?')) return;
    setBusyKey(`request:${request.id}`);
    setError('');
    try {
      await api.adminDeleteSupportRequest(request.id);
      setNotice('Support request deleted.');
      await loadInbox();
    } catch (err) { setError(err.message || 'Could not delete this request.'); }
    finally { setBusyKey(''); }
  };

  const endLiveSession = async (session) => {
    if (!window.confirm(`End ${session.host_name || 'this member'}’s live broadcast now? Everyone in the room will be disconnected.`)) return;
    setBusyKey(`live:${session.id}`);
    setError('');
    setNotice('');
    try {
      await api.adminEndLive(session.id);
      setNotice('Live broadcast ended.');
      await loadInbox();
    } catch (err) { setError(err.message || 'Could not end this live broadcast.'); }
    finally { setBusyKey(''); }
  };

  const openReports = reports.filter(reportIsOpen).length;
  const visibleReports = reports.filter((report) => reportFilter === 'all' || (reportFilter === 'open' ? reportIsOpen(report) : !reportIsOpen(report)));
  const actionUser = (id, name, email, isBanned, banUntil, banReason) => ({ id, name, email, is_banned: isBanned, ban_until: banUntil, ban_reason: banReason });
  const selectedUser = users.find((user) => String(user.id) === String(selectedUserId)) || null;
  const runUserAction = (event, user) => {
    const action = event.target.value;
    event.target.value = '';
    if (!action || !user) return;
    if (action === 'ban') suspend(user, 'Moderator account action');
    else if (action === 'unban') liftSuspension(user);
    else if (action === 'remove-name') removeUserContent(user, 'name');
    else if (action === 'remove-bio') removeUserContent(user, 'bio');
    else if (action === 'photos') togglePhotos(user.id);
  };

  return (
    <div className="moderation-backdrop" role="presentation">
      <section className="moderation-panel" role="dialog" aria-modal="true" aria-labelledby="moderation-title">
        <header className="moderation-header">
          <div>
            <span className="moderation-eyebrow">KRAVE · TRUST &amp; SAFETY</span>
            <h2 id="moderation-title">Moderation console</h2>
            <p>Review reports, protect members, and manage content.</p>
          </div>
          <button className="moderation-close" onClick={onClose} aria-label="Close moderation console">×</button>
        </header>

        <div className="moderation-stats" aria-label="Moderation summary">
          <div><strong>{openReports}</strong><span>Open reports</span></div>
          <div><strong>{reports.length}</strong><span>Recent reports</span></div>
          <div><strong>{requests.filter((row) => row.status !== 'resolved').length}</strong><span>Open requests</span></div>
        </div>

        <nav className="moderation-tabs" aria-label="Moderation sections">
          <button className={tab === 'reports' ? 'active' : ''} onClick={() => setTab('reports')}>Reports <span>{openReports}</span></button>
          <button className={tab === 'accounts' ? 'active' : ''} onClick={() => setTab('accounts')}>Accounts</button>
          <button className={tab === 'ai' ? 'active' : ''} onClick={() => setTab('ai')}>AI agents</button>
          <button className={tab === 'live' ? 'active' : ''} onClick={() => setTab('live')}>Live <span>{liveSessions.length}</span></button>
          <button className={tab === 'requests' ? 'active' : ''} onClick={() => setTab('requests')}>Support inbox</button>
        </nav>

        {(error || notice) && <div className={error ? 'moderation-alert error' : 'moderation-alert success'} role={error ? 'alert' : 'status'}>{error || notice}</div>}

        <div className="moderation-toolbar">
          <div><label htmlFor="jail-duration">Suspension length</label>
            <select id="jail-duration" value={duration} onChange={(event) => setDuration(event.target.value)}>
              {JAIL_DURATIONS.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
            </select>
          </div>
          {duration === 'custom' && <label className="moderation-custom-hours">Custom hours<input type="number" min="1" max="8760" step="1" value={customHours} onChange={(event) => setCustomHours(event.target.value)} aria-label="Custom suspension duration in hours" /></label>}
          <button className="btn-ghost" onClick={loadInbox} disabled={loading}>{loading ? 'Refreshing…' : '↻ Refresh inbox'}</button>
        </div>

        <div className="moderation-content">
          {loading && <div className="moderation-loading" role="status"><span className="moderation-spinner" /> Loading moderation data…</div>}

          {!loading && tab === 'live' && (
            <>
              <div className="moderation-section-heading"><div><h3>Active broadcasts</h3><p>Review live sessions and end a broadcast immediately if needed.</p></div></div>
              {liveSessions.length === 0 ? <div className="moderation-empty"><span>✓</span><strong>No active broadcasts</strong><p>Live sessions will appear here while they’re active.</p></div> : (
                <div className="moderation-list">
                  {liveSessions.map((session) => (
                    <article className="moderation-card" key={session.id}>
                      <div className="moderation-card-top"><span className="moderation-status open">LIVE</span><time>Started {formatDate(session.started_at)}</time></div>
                      <div className="moderation-member-meta"><strong>{session.title || 'Untitled broadcast'}</strong><span>{session.host_name} · {session.host_email} · Member #{session.host_id}</span></div>
                      <div className="moderation-actions"><button className="moderation-danger" onClick={() => endLiveSession(session)} disabled={busyKey === `live:${session.id}`}>{busyKey === `live:${session.id}` ? 'Ending…' : 'End broadcast'}</button></div>
                    </article>
                  ))}
                </div>
              )}
            </>
          )}

          {!loading && tab === 'reports' && (
            <>
              <div className="moderation-section-heading">
                <div><h3>Member reports</h3><p>Review each report and take an action where needed.</p></div>
                <div className="moderation-filters" aria-label="Report filter">
                  {['open', 'resolved', 'all'].map((filter) => <button key={filter} className={reportFilter === filter ? 'selected' : ''} onClick={() => setReportFilter(filter)}>{filter === 'open' ? 'Open' : filter === 'resolved' ? 'Reviewed' : 'All'}</button>)}
                </div>
              </div>
              {visibleReports.length === 0 && <div className="moderation-empty"><span>✓</span><strong>{reportFilter === 'open' ? 'No open reports' : 'Nothing to show'}</strong><p>New member reports will appear here.</p></div>}
              <div className="moderation-list">
                {visibleReports.map((report) => {
                  const user = actionUser(report.reported_id, report.reported_name, report.reported_email, report.reported_is_banned, report.reported_ban_until, report.reported_ban_reason);
                  return (
                    <article className={`moderation-card ${reportIsOpen(report) ? '' : 'reviewed'}`} key={report.id}>
                      <div className="moderation-card-top">
                        <span className={`moderation-status ${reportIsOpen(report) ? 'open' : 'closed'}`}>{reportIsOpen(report) ? 'Needs review' : 'Reviewed'}</span>
                        <time>{formatDate(report.created_at)}</time>
                      </div>
                      <div className="moderation-member">
                        <div className="moderation-avatar">{(report.reported_name || '?').slice(0, 1).toUpperCase()}</div>
                        <div className="moderation-member-meta"><strong>{report.reported_name}, {report.reported_age || 'age unknown'}</strong><span>{report.reported_email} · {report.reported_city || 'Location not set'}</span></div>
                        {report.reported_is_banned && <span className="moderation-status suspended">Suspended</span>}
                      </div>
                      <div className="moderation-report-text"><strong>{report.reason}</strong>{report.details && <p>{report.details}</p>}</div>
                      <p className="moderation-reporter">Reported by {report.reporter_name || 'Member'} · {report.reporter_email || 'email unavailable'} · Report #{report.id}</p>
                      <div className="moderation-actions">
                        <button className="btn-ghost" onClick={() => togglePhotos(report.reported_id)} disabled={photosLoading}>{photosFor === report.reported_id ? 'Hide photos' : 'Review photos'}</button>
                        {!report.resolved && <button className="moderation-primary" onClick={() => resolveReport(report)} disabled={busyKey === `report:${report.id}`}>{busyKey === `report:${report.id}` ? 'Saving…' : 'Mark reviewed'}</button>}
                        {report.reported_is_banned
                          ? <button className="moderation-success" onClick={() => liftSuspension(user)} disabled={busyKey === `unban:${user.id}`}>Lift suspension</button>
                          : <button className="moderation-danger" onClick={() => suspend(user, `Report #${report.id}: ${report.reason}`)} disabled={busyKey === `suspend:${user.id}`}>{busyKey === `suspend:${user.id}` ? 'Applying…' : duration === 'permanent' ? 'Permanently ban' : 'Suspend account'}</button>}
                      </div>
                      {photosFor === report.reported_id && <PhotoReview userId={report.reported_id} photos={photos} loading={photosLoading} busyKey={busyKey} onRemove={removePhoto} />}
                    </article>
                  );
                })}
              </div>
            </>
          )}

          {!loading && tab === 'accounts' && (
            <>
              <div className="moderation-section-heading"><div><h3>Users</h3><p>Browse all accounts or search by name, email, or exact user ID. Select a user to open their moderation details.</p></div></div>
              <form className="moderation-search" onSubmit={searchUsers}>
                <input value={searchText} onChange={(event) => setSearchText(event.target.value)} placeholder="Name, email, or user ID" aria-label="Search members" />
                <button className="moderation-primary" disabled={searching || directoryLoading}>{searching ? 'Searching…' : 'Search'}</button>
                {searchedText && <button type="button" className="btn-ghost" onClick={() => { setSearchText(''); loadAllUsers(1); }}>Show all users</button>}
              </form>
              {searching && <div className="moderation-loading"><span className="moderation-spinner" /> Searching accounts…</div>}
              {directoryLoading && <div className="moderation-loading"><span className="moderation-spinner" /> Loading account directory…</div>}
              {directoryMode && !directoryLoading && <p className="moderation-directory-count">Showing {users.length} of {directoryTotal} accounts.</p>}
              {!searching && !directoryLoading && searchedText && users.length === 0 && <div className="moderation-empty"><strong>No matching accounts</strong><p>Try another name, email, or exact ID.</p></div>}
              {!searching && !directoryLoading && directoryMode && users.length === 0 && <div className="moderation-empty"><strong>No accounts yet</strong></div>}

              {users.length > 0 && (
                <label className="moderation-user-picker">Choose a user
                  <select value={selectedUserId} onChange={(event) => { setSelectedUserId(event.target.value); setPhotosFor(null); setPhotos([]); setSelectedPhotoId(null); }}>
                    <option value="">Select an account…</option>
                    {users.map((user) => <option key={user.id} value={user.id}>{user.name || '[content removed]'} · {user.email} · #{user.id}</option>)}
                  </select>
                </label>
              )}

              {!selectedUser && users.length > 0 && <div className="moderation-empty"><strong>Select a user</strong><p>Their moderation details will appear here.</p></div>}
              {selectedUser && (
                <article className="moderation-user-detail">
                  <div className="moderation-user-heading">
                    {selectedUser.avatar_url
                      ? <img className="moderation-user-thumbnail" src={selectedUser.avatar_url} alt={`${selectedUser.name} profile thumbnail`} />
                      : <div className="moderation-user-thumbnail moderation-user-thumbnail-fallback">{(selectedUser.name || '?').slice(0, 1).toUpperCase()}</div>}
                    <div className="moderation-user-title"><h4>{selectedUser.name}</h4><span>Member #{selectedUser.id}</span></div>
                    <span className={`moderation-status ${selectedUser.online ? 'closed' : 'open'}`}>{selectedUser.online ? 'Online' : 'Offline'}</span>
                  </div>
                  <dl className="moderation-user-info">
                    <div><dt>Email</dt><dd>{selectedUser.email}</dd></div>
                    <div><dt>Age</dt><dd>{selectedUser.age == null ? 'Not provided' : `${selectedUser.age} (self-reported)`}</dd></div>
                    <div><dt>Date of birth</dt><dd>Not collected by KRAVE</dd></div>
                    <div><dt>Location</dt><dd>{selectedUser.city || 'Not provided'}</dd></div>
                    <div className="moderation-user-about"><dt>About me</dt><dd>{selectedUser.bio || 'No About me text'}</dd></div>
                    <div><dt>Signed up</dt><dd>{formatDate(selectedUser.created_at)}</dd></div>
                    <div><dt>Last seen</dt><dd>{selectedUser.online ? 'Active now' : selectedUser.last_active ? formatDate(selectedUser.last_active) : 'No activity recorded'}</dd></div>
                  </dl>
                  <p className="moderation-privacy-note">Only the member’s selected suburb/city is shown. This panel does not expose passwords, IP addresses, exact coordinates, or other security credentials.</p>
                  {selectedUser.is_banned && <p className="moderation-ban-note">Suspended{selectedUser.ban_until ? ` until ${formatDate(selectedUser.ban_until)}` : ' permanently'} · {selectedUser.ban_reason || 'Admin moderation action'}</p>}
                  <label className="moderation-user-actions">Moderator actions
                    <select defaultValue="" disabled={selectedUser.is_admin} onChange={(event) => runUserAction(event, selectedUser)}>
                      <option value="">Choose an action…</option>
                      {selectedUser.is_banned
                        ? <option value="unban">Lift suspension</option>
                        : <option value="ban">Suspend / ban account</option>}
                      <option value="remove-name" disabled={selectedUser.name === '[content removed]'}>Remove display name</option>
                      <option value="remove-bio" disabled={selectedUser.bio === '[content removed]'}>Remove About me</option>
                      <option value="photos">Review / delete profile images</option>
                    </select>
                  </label>
                  {selectedUser.is_admin && <p className="moderation-privacy-note">Moderator accounts are protected from moderation actions here.</p>}
                  {photosFor === selectedUser.id && <PhotoReview userId={selectedUser.id} photos={photos} loading={photosLoading} busyKey={busyKey} onRemove={removePhoto} selectable selectedPhotoId={selectedPhotoId} onSelectPhoto={setSelectedPhotoId} />}
                </article>
              )}

              {directoryMode && users.length < directoryTotal && <button type="button" className="btn-ghost moderation-load-more" onClick={() => loadAllUsers(directoryPage + 1, true)} disabled={directoryLoading}>{directoryLoading ? 'Loading…' : `Load more users (${users.length} of ${directoryTotal})`}</button>}
            </>
          )}

          {!loading && tab === 'ai' && (
            <>
              <div className="moderation-section-heading"><div><h3>AI settings</h3><p>View and edit the provider, request limits, and reply timing used by every managed AI profile.</p></div></div>
              <form className="moderation-ai-form" onSubmit={saveAiSettings}>
                <div className="moderation-ai-fields">
                  <label className="moderation-ai-active"><input type="checkbox" checked={aiSettings.enabled} onChange={(event) => setAiSettings({ ...aiSettings, enabled: event.target.checked })} /><span>Enable AI replies</span></label>
                  <label>Provider type<select value={aiSettings.providerType} onChange={(event) => setAiSettings({ ...aiSettings, providerType: event.target.value })}><option value="openai-compatible">OpenAI-compatible chat completions</option><option value="ollama">Ollama native API</option></select></label>
                  <label>Provider API base URL <small>{aiSettings.providerType === 'ollama' ? 'Ollama server root or /api/chat endpoint; the server uses native chat format.' : 'OpenAI-compatible base URL; a host root automatically uses /v1/chat/completions.'}</small><input value={aiSettings.baseUrl} onChange={(event) => setAiSettings({ ...aiSettings, baseUrl: event.target.value })} maxLength={500} required /></label>
                  <label>Model <small>For Ollama, enter the exact installed model name and tag.</small><input value={aiSettings.model} onChange={(event) => setAiSettings({ ...aiSettings, model: event.target.value })} maxLength={120} required /></label>
                  <label className="moderation-ai-wide">Provider API key <small>{aiSettings.apiKeyConfigured ? 'A key is configured. It is write-only and never returned to the browser; leave blank to keep it.' : 'No key is configured. Ollama and some compatible providers do not require one.'}</small><input type="password" value={aiApiKey} onChange={(event) => { setAiApiKey(event.target.value); setClearAiApiKey(false); }} autoComplete="new-password" placeholder={aiSettings.apiKeyConfigured ? 'Leave blank to keep current key' : 'Optional for Ollama; enter provider key if required'} /></label>
                  {aiSettings.apiKeyConfigured && <label className="moderation-ai-active"><input type="checkbox" checked={clearAiApiKey} onChange={(event) => setClearAiApiKey(event.target.checked)} /><span>Clear the saved provider key</span></label>}
                  <label>Temperature<input type="number" min="0" max="2" step="0.1" value={aiSettings.temperature} onChange={(event) => setAiSettings({ ...aiSettings, temperature: event.target.value })} /></label>
                  <label>Maximum reply tokens<input type="number" min="1" max="8192" step="1" value={aiSettings.maxTokens} onChange={(event) => setAiSettings({ ...aiSettings, maxTokens: event.target.value })} /></label>
                  <label>Conversation messages sent<input type="number" min="1" max="50" step="1" value={aiSettings.maxContextMessages} onChange={(event) => setAiSettings({ ...aiSettings, maxContextMessages: event.target.value })} /></label>
                  <label>Provider timeout (seconds)<input type="number" min="1" max="180" step="1" value={aiSettings.timeoutSeconds} onChange={(event) => setAiSettings({ ...aiSettings, timeoutSeconds: event.target.value })} /></label>
                  {[
                    ['first', 'First reply delay'],
                    ['active', 'Ongoing chat delay'],
                    ['resumed', 'Resumed chat delay'],
                  ].map(([prefix, label]) => <React.Fragment key={prefix}>
                    <label>{label} minimum (seconds)<input type="number" min="0" max="3600" step="1" value={aiSettings[`${prefix}DelayMinSeconds`]} onChange={(event) => setAiSettings({ ...aiSettings, [`${prefix}DelayMinSeconds`]: event.target.value })} /></label>
                    <label>{label} maximum (seconds)<input type="number" min="0" max="3600" step="1" value={aiSettings[`${prefix}DelayMaxSeconds`]} onChange={(event) => setAiSettings({ ...aiSettings, [`${prefix}DelayMaxSeconds`]: event.target.value })} /></label>
                  </React.Fragment>)}
                  <div className="moderation-ai-wide moderation-ai-notice"><strong>Reply status: {aiSettings.runtimeStatus?.state || 'unknown'} · {aiSettings.providerReady ? 'Endpoint/model valid' : 'Provider settings invalid'} · {aiSettings.apiKeyConfigured ? 'API key set' : 'No API key'}</strong><span>{aiSettings.runtimeStatus?.detail || 'No AI reply attempt recorded yet.'}{aiSettings.runtimeStatus?.updatedAt ? ` Updated ${formatDate(aiSettings.runtimeStatus.updatedAt)}.` : ''}{aiSettings.runtimeStatus?.profileId ? ` Profile #${aiSettings.runtimeStatus.profileId}.` : ''}</span></div>
                </div>
                <div className="moderation-actions">
                  <button className="moderation-primary" type="submit" disabled={aiSettingsSaving}>{aiSettingsSaving ? 'Saving…' : 'Save AI settings'}</button>
                  <button className="btn-ghost" type="button" onClick={loadAiAgents} disabled={aiSettingsLoading}>{aiSettingsLoading ? 'Refreshing…' : 'Refresh status'}</button>
                </div>
              </form>
              <div className="moderation-section-heading"><div><h3>AI agent accounts</h3><p>Create and maintain managed profile accounts.</p></div></div>
              <div className="moderation-ai-notice"><strong>AI profile accounts</strong><span>Active profiles appear to members whose regular filters match and can generate replies when the server provider is configured. Profiles do not swipe automatically. The system generates a random non-login credential, so no email or password is needed.</span></div>
              {aiLoading && <div className="moderation-loading"><span className="moderation-spinner" /> Loading AI profiles…</div>}
              {!aiLoading && aiAgents.length === 0 && <div className="moderation-empty"><strong>No AI profiles yet</strong><p>Create an account profile below.</p></div>}
              {!aiLoading && aiAgents.length > 0 && <div className="moderation-list">
                {aiAgents.map((agent) => (
                  <article className="moderation-card" key={agent.id}>
                    <div className="moderation-card-top"><span className={`moderation-status ${agent.active ? 'closed' : 'open'}`}>{agent.active ? 'Active' : 'Paused'}</span><time>AI profile · #{agent.id}</time></div>
                    <div className="moderation-ai-agent-heading">
                      {agent.avatar_url ? <img src={agent.avatar_url} alt={`${agent.name} profile`} /> : <div className="moderation-ai-avatar-fallback">{agent.name?.[0] || 'AI'}</div>}
                      <div className="moderation-member-meta"><strong>{agent.name}, {agent.age}</strong><span>{agent.gender || 'Gender not specified'} · {agent.city || 'Location not set'}</span></div>
                      <span className="ai-profile-badge">AI PROFILE</span>
                    </div>
                    {agent.bio && <p className="moderation-ai-bio">{agent.bio}</p>}
                    {agent.operator_notes && <p className="moderation-ai-notes"><strong>Private notes:</strong> {agent.operator_notes}</p>}
                    {agent.reply_instructions && <p className="moderation-ai-notes"><strong>Reply style:</strong> {agent.reply_instructions}</p>}
                    <div className="moderation-actions">
                      <button className="btn-ghost" onClick={() => editAiAgent(agent)}>Edit account setup</button>
                      <button className="btn-ghost" onClick={() => togglePhotos(agent.id)} disabled={photosLoading}>{photosFor === agent.id ? 'Hide photos' : 'Review photos'}</button>
                      <label className="moderation-ai-upload">{busyKey === `ai-photo:${agent.id}` ? 'Uploading…' : 'Add photo'}<input type="file" accept="image/*" onChange={(event) => uploadAiPhoto(agent.id, event)} disabled={busyKey === `ai-photo:${agent.id}`} /></label>
                      <button className="btn-ghost" onClick={() => toggleAiImageLibrary(agent.id)}>{aiImagesFor === agent.id ? 'Hide share library' : 'Manage shareable images'}</button>
                      <button className={agent.active ? 'moderation-danger' : 'moderation-success'} onClick={() => toggleAiAgent(agent)} disabled={busyKey === `ai-status:${agent.id}`}>{busyKey === `ai-status:${agent.id}` ? 'Saving…' : agent.active ? 'Pause profile' : 'Activate profile'}</button>
                    </div>
                    {photosFor === agent.id && <PhotoReview userId={agent.id} photos={photos} loading={photosLoading} busyKey={busyKey} onRemove={removePhoto} />}
                    {aiImagesFor === agent.id && <section className="moderation-ai-image-library">
                      <h4>Images she can share</h4>
                      <p>These are finished images she can attach to a chat reply. Add a short description and tags so requests such as “beach selfie” can match the right image. Explicit images are only selected when an adult member asks for nude/explicit content.</p>
                      <div className="moderation-ai-image-upload-form">
                        <label>Category<select value={aiImageDraft.category} onChange={(event) => setAiImageDraft((current) => ({ ...current, category: event.target.value }))}><option value="normal">Normal</option><option value="explicit">Explicit (nudes)</option></select></label>
                        <label>Description<input value={aiImageDraft.description} maxLength={240} onChange={(event) => setAiImageDraft((current) => ({ ...current, description: event.target.value }))} placeholder="For example, smiling at the beach" /></label>
                        <label>Tags <small>Comma-separated</small><input value={aiImageDraft.tags} maxLength={500} onChange={(event) => setAiImageDraft((current) => ({ ...current, tags: event.target.value }))} placeholder="beach, selfie, sunset" /></label>
                        <label className="moderation-ai-upload">{busyKey === `ai-library-upload:${agent.id}` ? 'Uploading…' : 'Upload image'}<input type="file" accept="image/*" onChange={(event) => uploadAiLibraryImage(agent.id, event)} disabled={busyKey === `ai-library-upload:${agent.id}`} /></label>
                      </div>
                      {aiImagesLoading && <div className="moderation-photo-loading"><span className="moderation-spinner" /> Loading shareable images…</div>}
                      {!aiImagesLoading && aiImages.length === 0 && <div className="moderation-photo-empty">No shareable images uploaded yet.</div>}
                      <div className="moderation-ai-image-grid">{aiImages.map((image) => <article className="moderation-ai-image-card" key={image.id}>
                        <AiLibraryImagePreview image={image} />
                        <div><strong>{image.category === 'explicit' ? 'Explicit' : 'Normal'}</strong>{image.description && <span>{image.description}</span>}{image.tags?.length > 0 && <small>{image.tags.join(', ')}</small>}</div>
                        <button className="moderation-danger" onClick={() => deleteAiLibraryImage(agent.id, image)} disabled={busyKey === `ai-library-delete:${image.id}`}>{busyKey === `ai-library-delete:${image.id}` ? 'Removing…' : 'Remove image'}</button>
                      </article>)}</div>
                    </section>}
                  </article>
                ))}
              </div>}
              <form className="moderation-ai-form" onSubmit={saveAiAgent}>
                <h4>{editingAiId ? `Edit AI account #${editingAiId}` : 'Set up an AI agent account'}</h4>
                <p>Configure the public profile, private operator notes, and this profile’s reply style. Reply style instructions are sent to the configured model; private operator notes are not.</p>
                <div className="moderation-ai-fields">
                  <label>Display name<input value={aiForm.name} maxLength={60} onChange={(event) => setAiForm({ ...aiForm, name: event.target.value })} required /></label>
                  <label>Age<input type="number" min="18" max="99" step="1" value={aiForm.age} onChange={(event) => setAiForm({ ...aiForm, age: event.target.value })} required /></label>
                  <label>Gender<select value={aiForm.gender} onChange={(event) => setAiForm({ ...aiForm, gender: event.target.value })}><option value="">Prefer not to say</option><option>Female</option><option>Male</option><option>Non-binary</option></select></label>
                  <label>Show me<select value={aiForm.showMe} onChange={(event) => setAiForm({ ...aiForm, showMe: event.target.value })}><option value="everyone">Everyone</option><option value="women">Women</option><option value="men">Men</option><option value="nonbinary">Non-binary people</option></select></label>
                  <label className="moderation-ai-wide">Suburb / city<input value={aiForm.city} maxLength={80} onChange={(event) => setAiForm({ ...aiForm, city: event.target.value })} placeholder="For example, Melbourne" required /></label>
                  <label className="moderation-ai-wide">About me<textarea value={aiForm.bio} maxLength={1000} rows={4} onChange={(event) => setAiForm({ ...aiForm, bio: event.target.value })} placeholder="Visible to members whose regular profile filters match" /></label>
                  <label className="moderation-ai-wide">Interests <small>Comma-separated, up to 20</small><input value={aiForm.interests} onChange={(event) => setAiForm({ ...aiForm, interests: event.target.value })} placeholder="Music, food, travel" /></label>
                  <label className="moderation-ai-wide">Reply style / instructions <small>Private admin-only instructions sent to the configured model. Up to 2,000 characters.</small><textarea value={aiForm.replyInstructions} maxLength={2000} rows={4} onChange={(event) => setAiForm({ ...aiForm, replyInstructions: event.target.value })} placeholder="For example: Be upbeat and playful, keep replies brief, and ask one thoughtful follow-up question at a time." /></label>
                  <label className="moderation-ai-wide">Private operator notes<textarea value={aiForm.operatorNotes} maxLength={5000} rows={4} onChange={(event) => setAiForm({ ...aiForm, operatorNotes: event.target.value })} placeholder="Private admin-only context. Not sent to the reply model." /></label>
                  <label className="moderation-ai-active"><input type="checkbox" checked={aiForm.active} onChange={(event) => setAiForm({ ...aiForm, active: event.target.checked })} /><span>Show this AI profile to members matching regular filters</span></label>
                </div>
                <div className="moderation-actions">
                  <button className="moderation-primary" type="submit" disabled={busyKey === `ai:${editingAiId || 'new'}`}>{busyKey === `ai:${editingAiId || 'new'}` ? 'Saving…' : editingAiId ? 'Save account setup' : 'Create AI account'}</button>
                  {editingAiId && <button className="btn-ghost" type="button" onClick={resetAiForm} disabled={busyKey.startsWith('ai:')}>Cancel editing</button>}
                </div>
              </form>
            </>
          )}

          {!loading && tab === 'requests' && (
            <>
              <div className="moderation-section-heading"><div><h3>Contact &amp; privacy inbox</h3><p>Requests do not send email notifications. Check this inbox regularly.</p></div></div>
              {requests.length === 0 && <div className="moderation-empty"><span>✓</span><strong>Inbox is empty</strong><p>New requests from /support will appear here.</p></div>}
              <div className="moderation-list">
                {requests.map((request) => (
                  <article className={`moderation-card ${request.status === 'resolved' ? 'reviewed' : ''}`} key={request.id}>
                    <div className="moderation-card-top"><span className={`moderation-status ${request.status === 'resolved' ? 'closed' : 'open'}`}>{request.status === 'resolved' ? 'Reviewed' : request.category}</span><time>{formatDate(request.created_at)}</time></div>
                    <div className="moderation-member-meta"><strong>{request.name || 'No name provided'}</strong><span>{request.email} · {request.category}</span></div>
                    <p className="moderation-request-message">{request.message}</p>
                    <div className="moderation-actions">
                      {request.status !== 'resolved' && <button className="moderation-primary" onClick={() => resolveRequest(request)} disabled={busyKey === `request:${request.id}`}>{busyKey === `request:${request.id}` ? 'Saving…' : 'Mark reviewed'}</button>}
                      <button className="moderation-danger" onClick={() => deleteRequest(request)} disabled={busyKey === `request:${request.id}`}>Delete request</button>
                    </div>
                  </article>
                ))}
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}

function AiLibraryImagePreview({ image }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let active = true;
    getProtectedMediaUrl(image.url).then((url) => { if (active) setSrc(url); }).catch(() => {});
    return () => { active = false; };
  }, [image.url]);
  return src ? <img src={src} alt={`Managed ${image.category} image`} loading="lazy" /> : <div className="moderation-ai-image-placeholder">Loading image…</div>;
}

function PhotoReview({ userId, photos, loading, busyKey, onRemove, selectable = false, selectedPhotoId = null, onSelectPhoto }) {
  if (loading) return <div className="moderation-photo-loading"><span className="moderation-spinner" /> Loading profile images…</div>;
  if (!photos.length) return <div className="moderation-photo-empty">This member has no uploaded profile photos.</div>;
  const selectedPhoto = photos.find((photo) => photo.id === selectedPhotoId);
  return (
    <>
      <div className="moderation-photo-grid">
        {photos.map((photo) => (
          <article className={`moderation-photo-card ${selectable && photo.id === selectedPhotoId ? 'selected' : ''}`} key={photo.id}>
            {selectable
              ? <button type="button" className="moderation-photo-select" onClick={() => onSelectPhoto?.(photo.id)} aria-pressed={photo.id === selectedPhotoId}>
                  <img src={photo.url} alt="Select member profile image" loading="lazy" />
                  <span>{photo.is_avatar ? 'Main profile photo' : 'Gallery photo'}{photo.id === selectedPhotoId ? ' · Selected' : ''}</span>
                </button>
              : <a href={photo.url} target="_blank" rel="noreferrer"><img src={photo.url} alt="Member profile" loading="lazy" /></a>}
            {!selectable && <div><span>{photo.is_avatar ? 'Main profile photo' : 'Gallery photo'}</span><button className="moderation-danger" onClick={() => onRemove(userId, photo)} disabled={busyKey === `photo:${photo.id}`}>{busyKey === `photo:${photo.id}` ? 'Removing…' : 'Remove photo'}</button></div>}
          </article>
        ))}
      </div>
      {selectable && selectedPhoto && <div className="moderation-actions moderation-selected-photo-action"><button className="moderation-danger" onClick={() => onRemove(userId, selectedPhoto)} disabled={busyKey === `photo:${selectedPhoto.id}`}>{busyKey === `photo:${selectedPhoto.id}` ? 'Removing…' : 'Delete selected image'}</button></div>}
    </>
  );
}
