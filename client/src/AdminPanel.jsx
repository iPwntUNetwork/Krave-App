import React, { useCallback, useEffect, useState } from 'react';
import { api } from './api';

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
  const [editingUserId, setEditingUserId] = useState(null);
  const [nameDraft, setNameDraft] = useState('');
  const [bioDraft, setBioDraft] = useState('');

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
    setSearchedText(query);
    try { setUsers(await api.adminUsers(query)); }
    catch (err) { setError(err.message || 'Could not search accounts.'); setUsers([]); }
    finally { setSearching(false); }
  };

  const startProfileTextEdit = (user) => {
    setEditingUserId(user.id);
    setNameDraft(user.name || '');
    setBioDraft(user.bio || '');
    setError('');
    setNotice('');
  };

  const saveProfileText = async (user) => {
    const name = nameDraft.trim();
    const bio = bioDraft.trim();
    if (!name || name.length > 60) {
      setError('Display name must be between 1 and 60 characters.');
      return;
    }
    if (bio.length > 1000) {
      setError('Bio must be 1000 characters or fewer.');
      return;
    }
    if (!window.confirm(`Save the edited display name and bio for ${user.name}? This change will be visible on their profile.`)) return;
    setBusyKey(`profile-text:${user.id}`);
    setError('');
    setNotice('');
    try {
      const updated = await api.adminUpdateUserProfileText(user.id, name, bio);
      setUsers((current) => current.map((row) => row.id === user.id ? { ...row, name: updated.name, bio: updated.bio } : row));
      setEditingUserId(null);
      setNotice('Member display name and bio updated.');
    } catch (err) { setError(err.message || 'Could not update this member’s profile text.'); }
    finally { setBusyKey(''); }
  };

  const togglePhotos = async (userId) => {
    if (photosFor === userId) {
      setPhotosFor(null);
      setPhotos([]);
      return;
    }
    setPhotosFor(userId);
    setPhotos([]);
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
      setPhotos((current) => current.filter((item) => item.id !== photo.id));
      setNotice('Photo removed from the profile. Cached copies can take time to expire.');
      await loadInbox();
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
              <div className="moderation-section-heading"><div><h3>Find an account</h3><p>Search by member name, email, or exact user ID.</p></div></div>
              <form className="moderation-search" onSubmit={searchUsers}>
                <input value={searchText} onChange={(event) => setSearchText(event.target.value)} placeholder="Name, email, or user ID" aria-label="Search members" />
                <button className="moderation-primary" disabled={searching || directoryLoading}>{searching ? 'Searching…' : 'Search'}</button>
                {searchedText && <button type="button" className="btn-ghost" onClick={() => { setSearchText(''); loadAllUsers(1); }}>Show all users</button>}
              </form>
              {searching && <div className="moderation-loading"><span className="moderation-spinner" /> Searching accounts…</div>}
              {directoryLoading && <div className="moderation-loading"><span className="moderation-spinner" /> Loading account directory…</div>}
              {directoryMode && !directoryLoading && <p className="moderation-directory-count">Showing {users.length} of {directoryTotal} accounts.</p>}
              {!searching && !directoryLoading && searchedText && users.length === 0 && <div className="moderation-empty"><strong>No matching accounts</strong><p>Try another name, email, or exact ID.</p></div>}
              <div className="moderation-list">
                {users.map((user) => (
                  <article className="moderation-card" key={user.id}>
                    <div className="moderation-member">
                      <div className="moderation-avatar">{(user.name || '?').slice(0, 1).toUpperCase()}</div>
                      <div className="moderation-member-meta"><strong>{user.name}, {user.age || 'age unknown'} · ID {user.id}</strong><span>{user.email} · {user.city || 'Location not set'}</span></div>
                      {user.is_banned && <span className="moderation-status suspended">Suspended</span>}
                    </div>
                    {user.is_banned && <p className="moderation-ban-note">{user.ban_reason || 'Admin moderation action'}{user.ban_until ? ` · until ${formatDate(user.ban_until)}` : ' · permanent'}</p>}
                    <div className="moderation-actions">
                      {!user.is_admin && <button className="btn-ghost" onClick={() => editingUserId === user.id ? setEditingUserId(null) : startProfileTextEdit(user)} disabled={busyKey === `profile-text:${user.id}`}>{editingUserId === user.id ? 'Cancel text edit' : 'Edit name/bio'}</button>}
                      <button className="btn-ghost" onClick={() => togglePhotos(user.id)} disabled={photosLoading}>{photosFor === user.id ? 'Hide photos' : 'Review photos'}</button>
                      {!user.is_admin && (user.is_banned
                        ? <button className="moderation-success" onClick={() => liftSuspension(user)} disabled={busyKey === `unban:${user.id}`}>Lift suspension</button>
                        : <button className="moderation-danger" onClick={() => suspend(user, `Account moderation: ${searchedText}`)} disabled={busyKey === `suspend:${user.id}`}>{busyKey === `suspend:${user.id}` ? 'Applying…' : duration === 'permanent' ? 'Permanently ban' : 'Suspend account'}</button>)}
                    </div>
                    {editingUserId === user.id && (
                      <div className="moderation-profile-editor">
                        <p>Use this only to remove explicit or abusive wording; keep the member’s intended meaning where possible.</p>
                        <label>Display name
                          <input value={nameDraft} maxLength={60} onChange={(event) => setNameDraft(event.target.value)} />
                        </label>
                        <label>Bio
                          <textarea value={bioDraft} maxLength={1000} rows={4} onChange={(event) => setBioDraft(event.target.value)} />
                        </label>
                        <div className="moderation-actions">
                          <button className="moderation-primary" onClick={() => saveProfileText(user)} disabled={busyKey === `profile-text:${user.id}`}>{busyKey === `profile-text:${user.id}` ? 'Saving…' : 'Save name & bio'}</button>
                          <button className="btn-ghost" onClick={() => setEditingUserId(null)} disabled={busyKey === `profile-text:${user.id}`}>Cancel</button>
                        </div>
                      </div>
                    )}
                    {photosFor === user.id && <PhotoReview userId={user.id} photos={photos} loading={photosLoading} busyKey={busyKey} onRemove={removePhoto} />}
                  </article>
                ))}
              </div>
              {directoryMode && users.length < directoryTotal && <button type="button" className="btn-ghost moderation-load-more" onClick={() => loadAllUsers(directoryPage + 1, true)} disabled={directoryLoading}>{directoryLoading ? 'Loading…' : `Load more accounts (${users.length} of ${directoryTotal})`}</button>}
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

function PhotoReview({ userId, photos, loading, busyKey, onRemove }) {
  if (loading) return <div className="moderation-photo-loading"><span className="moderation-spinner" /> Loading profile images…</div>;
  if (!photos.length) return <div className="moderation-photo-empty">This member has no uploaded profile photos.</div>;
  return (
    <div className="moderation-photo-grid">
      {photos.map((photo) => (
        <article className="moderation-photo-card" key={photo.id}>
          <a href={photo.url} target="_blank" rel="noreferrer"><img src={photo.url} alt="Member profile" loading="lazy" /></a>
          <div><span>{photo.is_avatar ? 'Main profile photo' : 'Gallery photo'}</span><button className="moderation-danger" onClick={() => onRemove(userId, photo)} disabled={busyKey === `photo:${photo.id}`}>{busyKey === `photo:${photo.id}` ? 'Removing…' : 'Remove photo'}</button></div>
        </article>
      ))}
    </div>
  );
}
