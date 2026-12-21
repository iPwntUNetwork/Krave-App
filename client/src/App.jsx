import React, { useState, useEffect, useRef, useCallback } from 'react';
import { io } from 'socket.io-client';
import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { api, getPreviewAuthFallback, getProtectedMediaUrl, getRuntimeConfig, getToken, setToken } from './api';
import AdminPanel from './AdminPanel';
const LiveScreen = React.lazy(() => import('./LiveScreen.jsx'));
import './passkey.css';
import './private-media.css';

const AU_SUBURBS = [
  'Melbourne CBD', 'Fitzroy', 'St Kilda', 'Brunswick', 'Richmond', 'South Yarra',
  'Sydney CBD', 'Surry Hills', 'Bondi', 'Newtown', 'Parramatta', 'Manly',
  'Brisbane CBD', 'Fortitude Valley', 'South Bank', 'West End', 'Newstead',
  'Perth CBD', 'Northbridge', 'Fremantle', 'Scarborough',
  'Adelaide CBD', 'Glenelg', 'North Adelaide',
  'Canberra CBD', 'Braddon', 'Hobart', 'Sandy Bay', 'Darwin', 'Nightcliff',
];


function ProtectedImage({ src, ...props }) {
  const [resolvedSrc, setResolvedSrc] = useState(src);
  useEffect(() => {
    let active = true;
    setResolvedSrc(src);
    if (typeof src === 'string' && (src.startsWith('/api/private-photos/') || src.startsWith('/api/message-images/'))) {
      getProtectedMediaUrl(src).then((url) => { if (active) setResolvedSrc(url); });
    }
    return () => { active = false; };
  }, [src]);
  return <img src={resolvedSrc} {...props} />;
}

function Avatar({ user, size = 48, className = '' }) {
  const initials = (user?.name || '?')
    .split(' ')
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  if (user?.avatar_url) {
    return <img src={user.avatar_url} alt={user.name} className={`avatar ${className}`} style={{ width: size, height: size }} />;
  }
  return (
    <div className={`avatar avatar-fallback ${className}`} style={{ width: size, height: size, fontSize: size * 0.38 }}>
      {initials}
    </div>
  );
}

function timeAgo(iso) {
  if (!iso) return '';
  const diff = Date.now() - new Date(iso.replace(' ', 'T')).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d`;
  return new Date(iso.replace(' ', 'T')).toLocaleDateString();
}

function fmtTime(iso) {
  return new Date(iso.replace(' ', 'T')).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function formatGender(gender) {
  const value = String(gender || '').trim();
  if (!value) return '';
  const normalized = value.toLowerCase();
  if (normalized === 'female' || normalized === 'male') return normalized[0].toUpperCase() + normalized.slice(1);
  if (normalized === 'nonbinary' || normalized === 'non-binary') return 'Non-binary';
  return value;
}

// Photo carousel with tap-left/tap-right navigation and progress dots
function PhotoCarousel({ photos, name, className = '', onTap, privateStartIndex = -1 }) {
  const [idx, setIdx] = useState(0);
  const list = photos && photos.length ? photos : [];
  if (!list.length) {
    return (
      <div className={`carousel carousel-empty ${className}`} onClick={onTap}>
        <div className="carousel-initial">{(name || '?')[0]}</div>
      </div>
    );
  }
  // NOTE: the parent card captures the pointer for drag gestures, so the carousel
  // can't rely on getting pointerup. Tap detection happens on pointerdown, and the
  // card's drag threshold (90px) means small taps never trigger a swipe.
  const onDown = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const right = e.clientX - rect.left > rect.width / 2;
    setIdx((i) => Math.min(list.length - 1, Math.max(0, i + (right ? 1 : -1))));
  };
  return (
    <div className={`carousel ${className}`} onPointerDown={onDown}>
      <ProtectedImage src={list[idx]} alt={`${name} photo ${idx + 1}`} draggable={false} />
      {privateStartIndex >= 0 && idx >= privateStartIndex && <span className="private-photo-badge">🔒 Private photo</span>}
      {list.length > 1 && (
        <>
          <div className="carousel-dots">
            {list.map((u, i) => <span key={u + i} className={i === idx ? 'on' : ''} />)}
          </div>
          <div className="carousel-count">{idx + 1}/{list.length}</div>
        </>
      )}
    </div>
  );
}

// Downscale any picked image to a square-ish JPEG <=1024px before upload
function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) return reject(new Error('Please choose an image file'));
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const max = 1024;
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const w = Math.round(img.width * scale);
      const h = Math.round(img.height * scale);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that image')); };
    img.src = url;
  });
}

// Human-readable time until an ISO timestamp (for the daily swipe reset).
function timeLeft(iso) {
  if (!iso) return '';
  const ms = new Date(iso).getTime() - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const mins = Math.ceil(ms / 60000);
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  return hours > 0 ? `${hours}h ${rest}m` : `${rest}m`;
}

// ---------------- Legal ----------------
const LEGAL_VERSION = '2026-12-13.5';
const LEGAL = {
  terms: {
    title: 'Terms of Service',
    sections: [
      { heading: '1. Who can use KRAVE', text: 'KRAVE is for people aged 18 and over. By creating an account, you confirm that you are at least 18. Age is self-declared; KRAVE does not currently verify identity or date of birth. Do not create an account if you are under 18.' },
      { heading: '2. Your account', text: 'Give accurate information, keep your login details secure, and use one account for yourself. You are responsible for activity through your account. Tell us promptly through the in-app support page if you believe someone has accessed it without permission.' },
      { heading: '3. Respectful and lawful use', text: 'Do not harass, threaten, stalk, discriminate against, impersonate, defraud, spam, exploit, or endanger anyone. Do not use KRAVE for unlawful activity, to share another person’s private information, or to bypass a block or suspension. Do not upload illegal, intimate, exploitative, hateful, or otherwise harmful content.' },
      { heading: '4. Photos, streams and other content', text: 'Only upload or broadcast content you own or have permission to share. Do not post another person’s image or include them in a live broadcast without their consent. You keep ownership of your content. You give KRAVE App permission to host, resize, display and deliver uploaded content only as needed to operate KRAVE and its safety features. Live audio and video are transmitted in real time through LiveKit to people who join the broadcast; KRAVE does not record or store live broadcasts by default. Viewers may still capture or save what they can see or hear. Public profile images may be retrieved by anyone with their image URL. Private photos are intended only for your mutual matches, and images sent in chat are intended only for the conversation participants; do not treat either feature as protection against screenshots or saving by an authorized viewer. You can remove your photos; public image caches may take time to expire.' },
      { heading: '5. Safety and moderation', text: 'Use block and report tools when needed. Meet people offline at your own discretion; consider meeting in a public place, telling someone you trust, and arranging your own transport. Only broadcast yourself or people who have clearly agreed to be on camera, and do not use live streams to harass, exploit, threaten, or endanger anyone. KRAVE may review reports, end a live broadcast, remove content, restrict features, temporarily suspend (“jail”), or permanently ban accounts when reasonably needed to protect users or enforce these Terms. You may contact support to question an action.' },
      { heading: '6. Service availability and liability', text: 'KRAVE is provided on an “as available” basis. We work to keep it operating but cannot promise uninterrupted or error-free service, that you will meet anyone, or that another user’s profile is accurate. To the extent permitted by law, KRAVE App is not responsible for user conduct or in-person interactions. Nothing in these Terms excludes rights that cannot legally be excluded.' },
      { heading: '7. Changes and contact', text: 'We may update the service or these Terms. If a material change affects your use, we will take reasonable steps to notify you in the app. Continued use after an updated version takes effect means you accept it. For questions or privacy requests, use the Contact & Privacy Requests page at /support.' },
    ],
  },
  privacy: {
    title: 'Privacy Policy',
    sections: [
      { heading: '1. Who handles your information', text: 'KRAVE App operates KRAVE and is responsible for the personal information described here. This policy explains what the app collects, why it is used, and the choices available to you.' },
      { heading: '2. Information we collect', text: 'We collect account details such as your email, password hash, name and age; profile details such as gender, bio, interests and suburb; location coordinates if you provide them; profile photos; and information needed to operate matches, likes, direct messages, and public chat-room messages. Public chat-room messages are stored and can be read by members who join that room. When you host or watch a live broadcast, your live audio/video is transmitted in real time by our live-streaming provider; KRAVE does not record or store live broadcasts by default. We also keep notification preferences, reports, blocks, support requests, live-session metadata such as host, title, start/end times and broadcast safety consent, and account/session and security records. If you enable browser push, we store that device’s push subscription endpoint and encryption keys.' },
      { heading: '3. How we use it', text: 'We use information to create and secure your account, verify your email, show nearby profiles using suburb/distance, operate discovery, matching, chat and live broadcasts, respond to reports and support requests, prevent abuse, enforce the Terms, and send account-verification and password-reset emails. If you opt in, we use your notification preferences and push subscription to send generic alerts for messages, matches and (for admins) safety reports by selected channels. Email alert content does not include message text. You can hide your profile from new Discover and Search listings in Profile; existing matches and chats remain available. Your precise coordinates are used for distance calculations and are not shown as an exact address to other members; your chosen suburb and approximate distance may be visible.' },
      { heading: '4. Photos and visibility', text: 'Public profile images are stored in Cloudflare R2 and delivered through the public images.kraveapp.date domain; anyone with an image URL may be able to retrieve those public images. Private photos and chat attachments are stored in a separate non-public object-storage bucket and delivered through KRAVE’s authenticated endpoints: private photos are available to the owner and current mutual matches, while a chat image is available only to the conversation participants and is blocked if either participant blocks the other. Public chat-room messages are stored and visible to members who join that room. Removing private content deletes its stored object; public profile-photo caches may take up to about an hour to expire. An authorized viewer may still capture or save an image.' },
      { heading: '5. Service providers and sharing', text: 'We do not sell personal information. We use service providers to run the app, including VPS hosting and PostgreSQL, Cloudflare R2/CDN for images, LiveKit to transmit live audio/video and process connection/session data needed for delivery, Resend for account-verification, password-reset, and optional notification emails; browser push services (such as the provider for your browser/device) when you opt in. KRAVE does not record or store broadcasts by default. Location lookups may be sent to OpenStreetMap Nominatim. Providers process information needed to deliver their service. We may disclose information where required by law or reasonably necessary to protect users, investigate abuse, or secure KRAVE.' },
      { heading: '6. Retention and your choices', text: 'You may edit profile details or delete your account from Profile. You can change in-app, push, and email notification preferences there; push can be disabled per device, and push services may also need to be disabled in your device/browser settings. Account deletion removes the account and associated profile, photos, likes, messages, notification preferences, push subscriptions, and notification logs from active KRAVE storage, subject to backup retention and information we need to retain for safety, dispute resolution or legal obligations. Reports and support requests are kept in the admin inbox until deleted or otherwise required for legitimate safety or record-keeping purposes.' },

      { heading: '7. Security and contact', text: 'We use access controls and security measures intended to protect information, but no online service can guarantee absolute security. To request access, correction, deletion, or ask a privacy question, use the Contact & Privacy Requests page at /support. KRAVE App will review and respond to requests; please do not send passwords or identity documents through the form.' },
    ],
  },
  safety: {
    title: 'Safety Tips',
    sections: [
      { heading: 'Meet thoughtfully', text: 'Meet in a public place for your first catch-up, tell a friend where you are going, and arrange your own transport.' },
      { heading: 'Protect your information', text: 'Never send money to someone you have only met online. Keep your address, workplace, financial and identity details private until you trust someone.' },
      { heading: 'Get help', text: 'Block and report anyone who makes you uncomfortable. If you feel unsafe in Australia, leave and contact emergency services on 000.' },
    ],
  },
};

function LegalScreen({ kind, onBack, publicPage = false }) {
  const doc = LEGAL[kind] || LEGAL.terms;
  const Title = publicPage ? 'h1' : 'h2';
  const SectionTitle = publicPage ? 'h2' : 'h3';
  useEffect(() => {
    if (!publicPage) return undefined;
    const previousTitle = document.title;
    document.title = `${doc.title} | KRAVE App`;
    return () => { document.title = previousTitle; };
  }, [doc.title, publicPage]);
  return (
    <div className={`legal-screen${publicPage ? ' public-legal-screen' : ''}`}>
      <div className={`legal-card${publicPage ? ' public-legal-card' : ''}`}>
        {publicPage ? (
          <nav className="public-legal-nav" aria-label="KRAVE legal pages">
            <a href="/">KRAVE App</a>
            <a href="/terms">Terms of Service</a>
            <a href="/privacy">Privacy Policy</a>
            <a href="/faq">FAQ</a>
            <a href="/support">Contact &amp; privacy requests</a>
          </nav>
        ) : <button className="btn-ghost" onClick={onBack}>← Back</button>}
        <Title>{doc.title}</Title>
        {doc.sections.map((section) => (
          <section className="legal-section" key={section.heading}>
            <SectionTitle>{section.heading}</SectionTitle>
            <p>{section.text}</p>
          </section>
        ))}
      </div>
    </div>
  );
}

function FAQPage() {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'FAQ | KRAVE App';
    return () => { document.title = previousTitle; };
  }, []);

  const questions = [
    {
      question: 'How do I install KRAVE as an app?',
      answer: <><p>KRAVE can be added to your device’s home screen for an app-like experience. You need an internet connection and a supported browser.</p><ul><li><strong>iPhone or iPad:</strong> Open KRAVE in Safari, tap the Share button, choose <em>Add to Home Screen</em>, then tap <em>Add</em>.</li><li><strong>Android:</strong> Open KRAVE in Chrome, tap the three-dot menu, then choose <em>Install app</em> or <em>Add to Home screen</em>.</li><li><strong>Computer:</strong> In Chrome or Edge, use the install icon in the address bar if shown, or open the browser menu and choose <em>Install KRAVE</em>.</li></ul><p>Menu wording can vary by browser and device. If you do not see an install option, update your browser or use the browser’s <em>Add to Home Screen</em> option where available.</p></>,
    },
    {
      question: 'Who can use KRAVE?',
      answer: <p>KRAVE is for adults aged 18 and over. You must be at least 18 to create or use an account.</p>,
    },
    {
      question: 'How do matching and messages work?',
      answer: <p>You can discover profiles and like people. When you both like each other, you match and can chat without the unmatched message limit. Before a match, members can send up to three messages per person in a rolling 24-hour period.</p>,
    },
    {
      question: 'How do I report or block someone?',
      answer: <p>Open the person’s profile or conversation and use its safety options to report or block them. Blocking severs the match and conversation. For urgent danger, contact local emergency services.</p>,
    },
    {
      question: 'How do chat rooms work?',
      answer: <p>Join a public room or create your own. Messages are stored and can be read by members who join the room. Please do not share information in a room that you only intend for one person to see.</p>,
    },
    {
      question: 'I need help with my account or a privacy request. What should I do?',
      answer: <p>Use the <a href="/support">Contact &amp; Privacy Requests</a> form. Never include your password, payment details, or intimate images.</p>,
    },
  ];

  return (
    <main className="faq-screen">
      <article className="faq-card">
        <nav className="faq-nav" aria-label="KRAVE navigation">
          <a href="/" className="faq-brand">KRAVE<span>.</span></a>
          <a href="/">Home / Sign in</a>
        </nav>
        <p className="faq-eyebrow">HELP &amp; ANSWERS</p>
        <h1>Frequently asked questions</h1>
        <p className="faq-intro">Quick answers to common questions about using KRAVE.</p>
        <div className="faq-list">
          {questions.map(({ question, answer }) => (
            <details className="faq-item" key={question}>
              <summary>{question}</summary>
              <div className="faq-answer">{answer}</div>
            </details>
          ))}
        </div>
        <p className="faq-contact">Still need help? <a href="/support">Contact KRAVE support</a>.</p>
        <footer className="faq-footer"><a href="/terms">Terms</a><a href="/privacy">Privacy</a><a href="/support">Contact &amp; privacy requests</a><span>18+ only</span></footer>
      </article>
    </main>
  );
}

function LaunchAnnouncement() {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'KRAVE launch is here! | KRAVE App';
    return () => { document.title = previousTitle; };
  }, []);

  return (
    <main className="launch-announcement-screen">
      <article className="launch-announcement-card">
        <nav className="launch-announcement-nav" aria-label="KRAVE announcement navigation">
          <a href="/" className="launch-announcement-brand">KRAVE<span>.</span></a>
          <a href="/">← Home</a>
        </nav>
        <p className="launch-announcement-eyebrow">ANNOUNCEMENT · 18 DECEMBER 2026</p>
        <h1>KRAVE launch is here!</h1>
        <p className="launch-announcement-lead">We opened KRAVE to the public on 18 December 2026, alongside the closure of Skout.com.</p>
        <p>We’re building a new place for the nightlife and party community to keep connecting. KRAVE brings together familiar ways to discover people, match, chat, and join live streams. We’d love your feedback during pre-launch—send ideas, questions, and reports through the in-app Support page. We’ll keep improving the site and adding features over the coming weeks.</p>

        <section className="launch-announcement-section">
          <h2>Free to join</h2>
          <p>KRAVE is free to use at launch. As the community grows, we plan to introduce optional premium features.</p>
        </section>
        <section className="launch-announcement-section">
          <h2>No ads for our first six months</h2>
          <p>We guarantee an ad-free experience through 18 June 2027. After that, occasional ads may be introduced to help cover infrastructure costs. If that changes, we’ll let members know.</p>
        </section>
        <section className="launch-announcement-section">
          <h2>How KRAVE handles your information</h2>
          <p>KRAVE stores account, profile, matching, chat, and safety-related information on its hosted application service and PostgreSQL database. Profile and private images are stored with Cloudflare R2. LiveKit delivers live audio and video; KRAVE does not record or store broadcasts by default. We also use Resend for account and email notifications, and browser push services if you opt in.</p>
          <p>Your profile visibility depends on your settings. Private photos are intended for mutual matches, and chat content is intended for the conversation participants. Authorized KRAVE team members may access relevant information when needed to operate the service, respond to support requests, or handle safety reports. We do not sell personal information. As with any online service, people who can view content may still save or capture it.</p>
          <p>Read more at <a href="/privacy">kraveapp.date/privacy</a>.</p>
        </section>

        <footer className="launch-announcement-footer">
          <div><strong>KRAVE App</strong><span>Hookup, Party, Play!</span></div>
          <div className="launch-announcement-actions">
            <a className="launch-announcement-join" href="/">Join now</a>
            <a href="https://youtube.com/shorts/fKsYc-CVYKo?si=vQ6lhLydmafUnv3F" target="_blank" rel="noreferrer">Watch the video ↗</a>
          </div>
          <small>18+ only.</small>
        </footer>
      </article>
    </main>
  );
}

function SupportScreen({ onBack }) {
  const [form, setForm] = useState({ name: '', email: '', category: 'privacy', message: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      await api.submitSupportRequest(form);
      setSent(true);
      setForm({ name: '', email: '', category: 'privacy', message: '' });
    } catch (err) { setError(err.message); }
    setBusy(false);
  };
  return (
    <div className="legal-screen">
      <div className="legal-card support-card">
        <button className="btn-ghost" onClick={onBack}>← Back</button>
        <h2>Contact &amp; Privacy Requests</h2>
        <p>Use this form for privacy/data requests, account access or deletion help, safety concerns, or other support. An authorized KRAVE administrator will review your request and respond to the email you provide. This form does not send an automatic receipt.</p>
        <p className="legal-note">Please include only details needed to handle your request. Never send passwords, payment details, or intimate images here. Your request is stored in the admin inbox until an administrator deletes it.</p>
        {sent ? <div className="success" role="status">Your request has been received for review.</div> : (
          <form className="form" onSubmit={submit}>
            <label>Name (optional)<input value={form.name} maxLength={100} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} autoComplete="name" /></label>
            <label>Email<input type="email" value={form.email} maxLength={254} required onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} autoComplete="email" /></label>
            <label>Request type<select value={form.category} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}>
              <option value="privacy">Privacy or data request</option><option value="account">Account help</option><option value="safety">Safety concern</option><option value="other">Other</option>
            </select></label>
            <label>Message<textarea value={form.message} minLength={5} maxLength={5000} required rows={5} onChange={(e) => setForm((f) => ({ ...f, message: e.target.value }))} placeholder="Tell us how we can help…" /></label>
            {error && <div className="error" role="alert">{error}</div>}
            <button className="btn-primary btn-block" disabled={busy}>{busy ? 'Sending…' : 'Send request'}</button>
          </form>
        )}
      </div>
    </div>
  );
}

function ForgotPassword({ onBack, onShowLegal }) {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { await api.forgotPassword(email); setSent(true); }
    catch (err) { setError(err.message); }
    setBusy(false);
  };
  return (
    <div className="auth-screen">
      <div className="auth-card">
        <button className="btn-ghost" onClick={onBack}>← Back to login</button>
        <h2 className="auth-title">Reset password</h2>
        {sent ? (
          <p className="auth-note">If an account exists for that email, a reset link is on its way (check spam). The link expires in 1 hour.</p>
        ) : (
          <form onSubmit={submit} className="form">
            <label>Email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="you@example.com" /></label>
            {error && <div className="error">{error}</div>}
            <button className="btn-primary btn-block" disabled={busy}>{busy ? 'Sending…' : 'Send reset link'}</button>
          </form>
        )}
        <p className="auth-note">By using KRAVE you agree to our <button className="link-btn" onClick={() => onShowLegal('terms')}>Terms</button> and <button className="link-btn" onClick={() => onShowLegal('privacy')}>Privacy Policy</button>.</p>
      </div>
    </div>
  );
}

function ResetPassword({ token, onDone, onShowLegal }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { await api.resetPassword(token, password); setDone(true); }
    catch (err) { setError(err.message); }
    setBusy(false);
  };
  return (
    <div className="auth-screen">
      <div className="auth-card">
        <h2 className="auth-title">Set a new password</h2>
        {done ? (
          <>
            <p className="auth-note">Password updated. You can now log in.</p>
            <button className="btn-primary btn-block" onClick={onDone}>Back to login</button>
          </>
        ) : (
          <form onSubmit={submit} className="form">
            <label>New password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} autoComplete="new-password" placeholder="At least 8 characters" /></label>
            {error && <div className="error">{error}</div>}
            <button className="btn-primary btn-block" disabled={busy}>{busy ? 'Saving…' : 'Update password'}</button>
          </form>
        )}
        <p className="auth-note">By using KRAVE you agree to our <button className="link-btn" onClick={() => onShowLegal('terms')}>Terms</button> and <button className="link-btn" onClick={() => onShowLegal('privacy')}>Privacy Policy</button>.</p>
      </div>
    </div>
  );
}

// Google Identity Services button. Renders only when a client ID is configured.
function GoogleButton({ clientId, onCredential }) {
  const holder = useRef(null);
  const callbackRef = useRef(onCredential);
  callbackRef.current = onCredential;

  useEffect(() => {
    if (!clientId || !holder.current) return;
    let cancelled = false;
    let poll;
    const render = () => {
      if (cancelled || !holder.current || !window.google?.accounts?.id) return false;
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: (response) => { if (response?.credential) callbackRef.current(response.credential); },
        auto_select: false,
        cancel_on_tap_outside: true,
      });
      const availableWidth = Math.floor(holder.current.getBoundingClientRect().width);
      const buttonWidth = Math.max(120, Math.min(320, availableWidth));
      window.google.accounts.id.renderButton(holder.current, {
        type: 'standard',
        theme: 'outline',
        size: 'large',
        text: 'continue_with',
        shape: 'pill',
        width: buttonWidth,
      });
      return true;
    };
    if (!render()) {
      let script = document.getElementById('gsi-client');
      if (!script) {
        script = document.createElement('script');
        script.id = 'gsi-client';
        script.src = 'https://accounts.google.com/gsi/client';
        script.async = true;
        script.defer = true;
        document.head.appendChild(script);
      }
      const onLoad = () => { if (render()) clearInterval(poll); };
      script.addEventListener('load', onLoad);
      poll = setInterval(() => { if (render()) clearInterval(poll); }, 300);
      return () => { cancelled = true; clearInterval(poll); script.removeEventListener('load', onLoad); };
    }
    return () => { cancelled = true; };
  }, [clientId]);

  if (!clientId) return null;
  return <div className="google-signin" ref={holder} />;
}

// ---------------- Auth ----------------
function VerifyEmailScreen({ token, onDone, onShowLegal }) {
  const [state, setState] = useState({ loading: true, error: '', done: false });
  useEffect(() => {
    let cancelled = false;
    api.verifyEmail(token).then(() => {
      if (!cancelled) setState({ loading: false, error: '', done: true });
    }).catch((err) => {
      if (!cancelled) setState({ loading: false, error: err.message, done: false });
    });
    return () => { cancelled = true; };
  }, [token]);
  return (
    <div className="auth-screen">
      <div className="auth-card">
        <h2 className="auth-title">Verify your email</h2>
        {state.loading ? <p className="auth-note">Checking your verification link…</p> : state.done ? (
          <>
            <p className="auth-note">Your email is verified. You can now log in to KRAVE.</p>
            <button className="btn-primary btn-block" onClick={onDone}>Continue to log in</button>
          </>
        ) : (
          <>
            <div className="error">{state.error}</div>
            <p className="auth-note">You can request a fresh link from the login screen using your account email.</p>
            <button className="btn-ghost btn-block" onClick={onDone}>Back to login</button>
          </>
        )}
        <p className="auth-note">18+ only · <button className="link-btn" onClick={() => onShowLegal('terms')}>Terms</button> · <button className="link-btn" onClick={() => onShowLegal('privacy')}>Privacy</button></p>
      </div>
    </div>
  );
}

function AuthScreen({ onAuth }) {
  const [mode, setMode] = useState('login');
  const [view, setView] = useState(() => window.location.pathname === '/support' ? 'support' : 'auth'); // auth | forgot | legal | support
  const [legalKind, setLegalKind] = useState('terms');
  const [resetToken] = useState(() => {
    try { return new URLSearchParams(window.location.hash.slice(1)).get('reset'); } catch { return null; }
  });
  const [verificationToken, setVerificationToken] = useState(() => {
    try { return new URLSearchParams(window.location.hash.slice(1)).get('verify'); } catch { return null; }
  });
  const [verificationEmail, setVerificationEmail] = useState('');
  const [verificationNotice, setVerificationNotice] = useState('');
  const [verificationNeeded, setVerificationNeeded] = useState(false);
  const [verificationSending, setVerificationSending] = useState(false);
  const [form, setForm] = useState({ email: '', password: '', name: '', age: '', gender: '', show_me: 'everyone', city: '', lat: '', lng: '', bio: '', interests: '' });
  const [adultConfirmed, setAdultConfirmed] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState(false);
  const [geoNote, setGeoNote] = useState('');
  const [googleClientId, setGoogleClientId] = useState('');
  const [demoEnabled, setDemoEnabled] = useState(false);
  const [googleCredential, setGoogleCredential] = useState('');
  const [googleProfile, setGoogleProfile] = useState(null);
  const autoLocated = useRef(false);

  const loginWithPasskey = async () => {
    setBusy(true);
    setError('');
    try {
      if (!window.PublicKeyCredential || !window.isSecureContext) throw new Error('Passkeys require a supported browser and a secure connection.');
      const { flowId, options } = await api.passkeyLoginOptions();
      const response = await startAuthentication({ optionsJSON: options });
      const result = await api.passkeyLoginVerify(flowId, response);
      await onAuth(result.token);
    } catch (err) {
      setError(err.name === 'NotAllowedError' ? 'Passkey sign-in was cancelled or timed out. Please try again.' : err.message);
    }
    setBusy(false);
  };
  useEffect(() => {
    getRuntimeConfig().then((c) => { setGoogleClientId(c.googleClientId || ''); setDemoEnabled(c.demoEnabled === true); });
  }, []);
  useEffect(() => {
    const syncSupportRoute = () => setView(window.location.pathname === '/support' ? 'support' : 'auth');
    window.addEventListener('popstate', syncSupportRoute);
    return () => window.removeEventListener('popstate', syncSupportRoute);
  }, []);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const detectLocation = useCallback(({ silent = false } = {}) => {
    if (!navigator.geolocation) {
      if (!silent) alert('Geolocation is not supported on this device — type your suburb instead.');
      return;
    }
    setLocating(true);
    setGeoNote('');
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = pos.coords.latitude.toFixed(5);
        const lng = pos.coords.longitude.toFixed(5);
        let label = '';
        let geoError = '';
        try {
          const place = await api.reverseGeocode(lat, lng);
          if (place && place.label) label = place.label;
        } catch (err) {
          geoError = err && err.message ? err.message : '';
        }
        setForm((f) => ({ ...f, lat, lng, city: label || f.city }));
        setGeoNote(geoError || (label ? `Using ${label}.` : 'Location added — type your suburb if it looks wrong.'));
        setLocating(false);
      },
      (err) => {
        setLocating(false);
        if (silent) {
          setGeoNote('Allow location access for better matches, or type your suburb below.');
          return;
        }
        alert(err && err.code === 1
          ? 'Location permission was denied. Allow location access in your browser settings, or type your suburb.'
          : 'Could not get your location — check location services, or type your suburb.');
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 300000 }
    );
  }, []);

  useEffect(() => {
    if ((mode === 'register' || mode === 'google') && !autoLocated.current) {
      autoLocated.current = true;
      detectLocation({ silent: true });
    }
  }, [mode, detectLocation]);

  const locationPayload = () => {
    const city = form.city.trim();
    if (!city && !form.lat) throw new Error('Add your suburb so we can show you people nearby');
    return { city, lat: form.lat || undefined, lng: form.lng || undefined };
  };

  const resendVerification = async (email = form.email) => {
    setVerificationSending(true);
    setVerificationNotice('');
    try {
      await api.resendVerification(email);
      setVerificationNotice('If this account needs verification, we requested a fresh email. Check your inbox and spam folder; if it does not arrive, try again later.');
    } catch (err) {
      setVerificationNotice(err.message);
    }
    setVerificationSending(false);
  };

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setVerificationNeeded(false);
    setVerificationNotice('');
    try {
      let res;
      if (mode === 'google') {
        if (!adultConfirmed) throw new Error('Please confirm that you are 18 or older');
        if (!agreed) throw new Error('Please accept the Terms of Service and Privacy Policy');
        const ageNum = form.age ? Number(form.age) : NaN;
        if (!Number.isInteger(ageNum) || ageNum < 18 || ageNum > 99) throw new Error('You must be 18 or older to use KRAVE');
        res = await api.googleAuth({
          credential: googleCredential,
          name: form.name,
          age: ageNum,
          gender: form.gender,
          show_me: form.show_me,
          ageConfirmed: adultConfirmed,
          termsAccepted: agreed,
          bio: form.bio,
          interests: form.interests.split(',').map((s) => s.trim()).filter(Boolean),
          ...locationPayload(),
        });
      } else if (mode === 'register') {
        if (!adultConfirmed) throw new Error('Please confirm that you are 18 or older');
        if (!agreed) throw new Error('Please accept the Terms of Service and Privacy Policy');
        const ageNum = form.age ? Number(form.age) : NaN;
        if (!Number.isInteger(ageNum) || ageNum < 18 || ageNum > 99) throw new Error('You must be 18 or older to use KRAVE');
        res = await api.register({
          email: form.email,
          password: form.password,
          name: form.name,
          age: ageNum,
          gender: form.gender,
          show_me: form.show_me,
          ageConfirmed: adultConfirmed,
          termsAccepted: agreed,
          bio: form.bio,
          interests: form.interests.split(',').map((s) => s.trim()).filter(Boolean),
          ...locationPayload(),
        });
      } else {
        res = await api.login({ email: form.email, password: form.password });
      }
      if (res.verificationRequired) {
        setVerificationEmail(res.email || form.email);
        setVerificationNotice(res.emailSent === false
          ? 'Your account is saved, but we could not send the email right now. Use the button below to request another link.'
          : 'We sent a verification link. Please verify your email before logging in.');
        setMode('login');
        setForm((current) => ({ ...current, password: '' }));
        setVerificationNeeded(false);
      } else {
        await onAuth(res.token);
      }
    } catch (err) {
      setError(err.message);
      setVerificationNeeded(err.code === 'EMAIL_NOT_VERIFIED');
    }
    setBusy(false);
  };

  const demo = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await api.demoLogin();
      await onAuth(res.token);
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  };

  const googleSignIn = async (credential) => {
    setBusy(true);
    setError('');
    try {
      const res = await api.googleAuth({ credential });
      if (res.token) {
        await onAuth(res.token);
      } else if (res.needsProfile) {
        setGoogleCredential(credential);
        setGoogleProfile(res.profile);
        setForm((f) => ({ ...f, name: res.profile.name || f.name, email: res.profile.email || f.email }));
        setMode('google');
      }
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  };

  const cancelGoogle = () => {
    setMode('login');
    setGoogleCredential('');
    setGoogleProfile(null);
    setAdultConfirmed(false);
    setAgreed(false);
    setError('');
  };

  if (view === 'support') return <SupportScreen onBack={() => { try { window.history.replaceState(null, '', '/'); } catch {} setView('auth'); }} />;
  if (verificationToken) return <VerifyEmailScreen token={verificationToken} onDone={() => { try { window.history.replaceState(null, '', '/'); } catch {} setVerificationToken(null); }} onShowLegal={(kind) => { try { window.history.replaceState(null, '', '/'); } catch {} setVerificationToken(null); setLegalKind(kind); setView('legal'); }} />;
  if (verificationEmail) return (
    <div className="auth-screen"><div className="auth-card">
      <h2 className="auth-title">Verify your email</h2>
      <p className="auth-note">Your KRAVE account is ready, but you need to verify <strong>{verificationEmail}</strong> before you can log in. The link expires in 24 hours.</p>
      {verificationNotice && <p className="auth-note">{verificationNotice}</p>}
      <button className="btn-primary btn-block" onClick={() => resendVerification(verificationEmail)} disabled={verificationSending}>{verificationSending ? 'Sending…' : 'Resend verification email'}</button>
      <button className="btn-ghost btn-block" onClick={() => { setVerificationEmail(''); setForm((current) => ({ ...current, email: verificationEmail })); setMode('login'); }}>Back to login</button>
    </div></div>
  );
  if (resetToken) {
    if (view === 'legal') return <LegalScreen kind={legalKind} onBack={() => setView('auth')} />;
    return <ResetPassword token={resetToken} onDone={() => { try { window.history.replaceState(null, '', '/'); } catch {} setView('auth'); }} onShowLegal={(k) => { setLegalKind(k); setView('legal'); }} />;
  }
  if (view === 'forgot') return <ForgotPassword onBack={() => setView('auth')} onShowLegal={(k) => { setLegalKind(k); setView('legal'); }} />;
  if (view === 'legal') return <LegalScreen kind={legalKind} onBack={() => setView('auth')} />;

  return (
    <div className="auth-screen">
      <div className="auth-glow" aria-hidden="true" />
      <div className="auth-hero">
        <div className="hero-badge">AFTER DARK, YOUR WAY</div>
        <div className="auth-banner">
          <img src="/krave-editorial.jpg" alt="Friends laughing together at a rooftop gathering after dark" />
          <div className="auth-banner-copy"><span className="auth-banner-brand">KRAVE<span>.</span></span><span className="auth-banner-tagline">Hookup, Party, Play!</span></div>
        </div>
      </div>
      <div className="landing">
        <a className="home-announcement-link" href="/announcement/launch">
          <span>ANNOUNCEMENT · 18 DECEMBER 2026</span>
          <strong>KRAVE launch is here!</strong>
          <span className="home-announcement-read">Read the announcement <b aria-hidden="true">→</b></span>
        </a>
        <h1 className="landing-title">Good people.<br /><span className="text-gradient">Better nights.</span></h1>
        <p className="landing-sub">Meet your kind of people, find a spark, and make plans for tonight. Here for a hookup, a party, or seeing where the night goes? Start with a hello.</p>
        <div className="landing-points">
          <div className="landing-point"><span className="lp-icon">01</span><strong>Meet</strong><small>Find your kind of people</small></div>
          <div className="landing-point"><span className="lp-icon">02</span><strong>Party</strong><small>Make plans around town</small></div>
          <div className="landing-point"><span className="lp-icon">03</span><strong>Play</strong><small>Keep it fun and mutual</small></div>
        </div>
        <div className="landing-cta-row">
          <span className="landing-pill">Hookup, Party, Play!</span>
          <span className="landing-pill">18+ only</span>
          <span className="landing-pill">Free to join</span>
        </div>
        <p className="landing-install"><strong>Take KRAVE with you:</strong> add it to your home screen from your browser menu.</p>
      </div>
      <div className="auth-card">
        {mode !== 'google' && (
          <div className="auth-tabs">
            <button className={mode === 'login' ? 'active' : ''} onClick={() => { setAdultConfirmed(false); setAgreed(false); setMode('login'); }}>Log in</button>
            <button className={mode === 'register' ? 'active' : ''} onClick={() => { setAdultConfirmed(false); setAgreed(false); setMode('register'); }}>Sign up</button>
          </div>
        )}
        {mode === 'google' ? (
          <p className="auth-note google-complete-note">Signed in with Google as <strong>{googleProfile?.email}</strong>. Finish your profile to create your KRAVE account.</p>
        ) : googleClientId ? (
          <>
            <GoogleButton clientId={googleClientId} onCredential={googleSignIn} />
            <div className="auth-divider"><span>or</span></div>
          </>
        ) : null}
        <form onSubmit={submit} className="form">
          {(mode === 'register' || mode === 'google') && (
            <>
              <label>Name<input value={form.name} onChange={(e) => set('name', e.target.value)} required placeholder="Your first name" /></label>
              <div className="form-row">
                <label>Age<input type="number" min="18" max="99" step="1" required value={form.age} onChange={(e) => set('age', e.target.value)} placeholder="18 or older" /></label>
                <label>Gender
                  <select value={form.gender} onChange={(e) => set('gender', e.target.value)}>
                    <option value="">Prefer not to say</option>
                    <option>Female</option>
                    <option>Male</option>
                    <option>Non-binary</option>
                  </select>
                </label>
              </div>
              <label>Show me
          <select value={form.show_me} onChange={(e) => set('show_me', e.target.value)}>
            <option value="everyone">Everyone</option>
            <option value="women">Women</option>
            <option value="men">Men</option>
            <option value="nonbinary">Non-binary people</option>
          </select>
        </label>
        <label>Your suburb
                <input
                  value={form.city}
                  onChange={(e) => set('city', e.target.value)}
                  placeholder="e.g. Suburb or city"
                  maxLength={80}
                  list="au-suburbs"
                  autoComplete="address-level2"
                />
                <datalist id="au-suburbs">
                  {AU_SUBURBS.map((name) => <option key={name} value={name} />)}
                </datalist>
              </label>
              <button type="button" className="btn-ghost btn-small" onClick={() => detectLocation()} disabled={locating}>
                {locating ? '📍 Finding your location…' : '📍 Use my current location'}
              </button>
              {geoNote && <div className="geo-status">{geoNote}</div>}
              <label>Bio<textarea value={form.bio} onChange={(e) => set('bio', e.target.value)} rows="3" placeholder="Tell people a bit about yourself…" /></label>
              <label>Interests (comma separated)<input value={form.interests} onChange={(e) => set('interests', e.target.value)} placeholder="Coffee, live music, hiking" /></label>
            </>
          )}
          {mode !== 'google' && (
            <>
              <label>Email<input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} required placeholder="you@example.com" /></label>
              <label>Password<input type="password" value={form.password} onChange={(e) => set('password', e.target.value)} required minLength={mode === 'register' ? 8 : undefined} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} placeholder={mode === 'register' ? 'At least 8 characters' : '••••••••'} /></label>
            </>
          )}
          {(mode === 'register' || mode === 'google') && (
            <div className="consent-checks">
              <label className="check-row">
                <input type="checkbox" checked={adultConfirmed} onChange={(e) => setAdultConfirmed(e.target.checked)} required />
                <span>I confirm that I am 18 years of age or older.</span>
              </label>
              <label className="check-row">
                <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} required />
                <span>I have read and agree to the <button type="button" className="link-btn" onClick={() => { setLegalKind('terms'); setView('legal'); }}>Terms of Service</button> and <button type="button" className="link-btn" onClick={() => { setLegalKind('privacy'); setView('legal'); }}>Privacy Policy</button>.</span>
              </label>
            </div>
          )}
          {error && <div className="error">{error}</div>}
          {verificationNotice && verificationNeeded && <p className="auth-note">{verificationNotice}</p>}
          {verificationNeeded && <button type="button" className="btn-ghost btn-block" onClick={() => resendVerification(form.email)} disabled={verificationSending}>{verificationSending ? 'Sending…' : 'Resend verification email'}</button>}
          <button className="btn-primary btn-block" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Create account'}</button>
          {mode === 'google' && (
            <button type="button" className="btn-ghost btn-block" onClick={cancelGoogle}>Cancel</button>
          )}
        </form>
        {mode === 'login' && (
          <>
            <div className="auth-divider"><span>or sign in without a password</span></div>
            <button type="button" className="btn-ghost btn-block" onClick={loginWithPasskey} disabled={busy}>
              {busy ? 'Please wait…' : 'Sign in with a passkey'}
            </button>
            <button type="button" className="btn-ghost btn-block" onClick={() => setView('forgot')}>Forgot password?</button>
          </>
        )}
        {demoEnabled && (
          <>
            <button className="btn-ghost btn-block" onClick={demo} disabled={busy}>▶ Try the demo account</button>
            <p className="auth-note">Development preview · seeded profiles and messages</p>
          </>
        )}
        <p className="auth-note">18+ only · <button className="link-btn" onClick={() => { setLegalKind('terms'); setView('legal'); }}>Terms</button> · <button className="link-btn" onClick={() => { setLegalKind('privacy'); setView('legal'); }}>Privacy</button> · <button className="link-btn" onClick={() => { setLegalKind('safety'); setView('legal'); }}>Safety</button> · <a className="link-btn" href="/faq">FAQ</a> · <button className="link-btn" onClick={() => { window.history.pushState(null, '', '/support'); setView('support'); }}>Contact &amp; privacy requests</button> · <a className="link-btn" href="https://github.com/iPwntUNetwork/Krave-App" target="_blank" rel="noreferrer">Source code</a></p>
      </div>
    </div>
  );
}

// ---------------- Discover ----------------
function DiscoverScreen({ me, onOpenProfile, onMatch }) {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState({ maxDistance: 25, minAge: 18, maxAge: 99 });
  const [draft, setDraft] = useState(filters);
  const [showFilters, setShowFilters] = useState(false);
  const [drag, setDrag] = useState({ x: 0, active: false, startX: 0 });
  const [leaving, setLeaving] = useState(null);
  const [error, setError] = useState('');
  const [safetyFor, setSafetyFor] = useState(null);
  const [quota, setQuota] = useState(() => ({
    limit: me?.swipe_limit || 25,
    remaining: Number.isInteger(me?.swipes_remaining) ? me.swipes_remaining : null,
    resetAt: me?.swipes_reset_at || null,
  }));

  useEffect(() => {
    let cancelled = false;
    api.me()
      .then((m) => {
        if (cancelled) return;
        setQuota({
          limit: m.swipe_limit || 25,
          remaining: Number.isInteger(m.swipes_remaining) ? m.swipes_remaining : null,
          resetAt: m.swipes_reset_at || null,
        });
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setUsers(await api.discover(filters));
    } catch (e) {
      setError(e.message);
    }
    setLoading(false);
  }, [filters]);

  useEffect(() => { load(); }, [load]);

  const top = users[0];
  const topGender = formatGender(top?.gender);

  const swipe = (type) => {
    if (!top || leaving) return;
    if (quota.remaining === 0) {
      setError(`You've used all ${quota.limit} swipes for today${quota.resetAt ? ` — resets in ${timeLeft(quota.resetAt)}` : ''}.`);
      return;
    }
    const user = top;
    setLeaving(type === 'like' ? 'right' : 'left');
    setTimeout(async () => {
      setUsers((u) => u.slice(1));
      setLeaving(null);
      setDrag({ x: 0, active: false, startX: 0 });
      try {
        const res = await api.swipe(user.id, type);
        if (res.swipes) {
          setQuota({ limit: res.swipes.limit, remaining: res.swipes.remaining, resetAt: res.swipes.resetAt });
        }
        if (res.matched && res.match) onMatch(res.match);
      } catch (e) {
        if (e.code === 'SWIPE_LIMIT') {
          setQuota((q) => ({ ...q, limit: e.data?.limit ?? q.limit, remaining: 0, resetAt: e.data?.resetAt ?? q.resetAt }));
          setError(e.message);
        }
      }
    }, 260);
  };

  const onPointerDown = (e) => {
    if (!top) return;
    // Don't hijack taps on buttons inside the card (safety menu, etc.)
    if (e.target.closest('button, a, input, select, textarea')) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* noop */ }
    setDrag({ x: 0, active: true, startX: e.clientX });
  };
  const onPointerMove = (e) => {
    if (drag.active) setDrag((d) => ({ ...d, x: e.clientX - d.startX }));
  };
  const onPointerUp = () => {
    if (!drag.active) return;
    if (drag.x > 90) swipe('like');
    else if (drag.x < -90) swipe('pass');
    else setDrag({ x: 0, active: false, startX: 0 });
  };

  const cardStyle = leaving
    ? { transform: `translateX(${leaving === 'right' ? '120%' : '-120%'}) rotate(${leaving === 'right' ? 12 : -12}deg)`, transition: 'transform 0.26s ease-in' }
    : { transform: `translateX(${drag.x}px) rotate(${drag.x * 0.06}deg)`, transition: drag.active ? 'none' : 'transform 0.25s ease' };

  return (
    <div className="discover">
      <div className="discover-head">
        <h2>Discover</h2>
        <div className="discover-tools">
          {quota.remaining != null && (
            <span className={`swipe-quota ${quota.remaining === 0 ? 'out' : quota.remaining <= 5 ? 'low' : ''}`}>
              {quota.remaining} introductions left
            </span>
          )}
          <button className="btn-ghost btn-small" onClick={() => setShowFilters((s) => !s)}>⚙ Filters</button>
        </div>
      </div>

      {showFilters && (
        <div className="filters">
          <label>Max distance: <strong>{draft.maxDistance} km</strong></label>
          <input type="range" min="5" max="100" value={draft.maxDistance} onChange={(e) => setDraft({ ...draft, maxDistance: +e.target.value })} />
          <div className="form-row">
            <label>Age from<input type="number" min="18" max="99" value={draft.minAge} onChange={(e) => setDraft({ ...draft, minAge: +e.target.value })} /></label>
            <label>Age to<input type="number" min="18" max="99" value={draft.maxAge} onChange={(e) => setDraft({ ...draft, maxAge: +e.target.value })} /></label>
          </div>
          <button className="btn-primary btn-block" onClick={() => { setFilters(draft); setShowFilters(false); }}>Apply filters</button>
        </div>
      )}

      {error && <div className="error">{error}</div>}

      {quota.remaining === 0 && (
        <div className="swipe-limit">
          <strong>Your daily introductions are complete</strong>
          <span>Your allowance refreshes in 24 hours{quota.resetAt ? ` — ${timeLeft(quota.resetAt)} remaining` : ''}.</span>
        </div>
      )}

      {loading ? (
        <div className="empty">Finding people near you…</div>
      ) : !top ? (
        <div className="empty">
          <div className="empty-emoji">✧</div>
          <h3>You're all caught up</h3>
          <p>No more people nearby right now. Try widening your filters or check back later.</p>
          <button className="btn-primary" onClick={() => { setFilters({ maxDistance: 100, minAge: 18, maxAge: 99 }); setDraft({ maxDistance: 100, minAge: 18, maxAge: 99 }); }}>Show everyone within 100 km</button>
        </div>
      ) : (
        <>
          <div className="card-stack">
            {users[1] && (
              <div className="card card-behind">
                <div className="card-photo">
                  {users[1].avatar_url ? <img src={users[1].avatar_url} alt="" /> : <Avatar user={users[1]} size={110} />}
                </div>
                <div className="card-body">
                  <div className="card-title">{users[1].name}, {users[1].age}</div>
                </div>
              </div>
            )}
            <div
              className="card"
              style={cardStyle}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
            >
              <div className="stamp stamp-like" style={{ opacity: drag.x > 20 ? Math.min(1, drag.x / 80) : 0 }}>INTERESTED</div>
              <div className="stamp stamp-pass" style={{ opacity: drag.x < -20 ? Math.min(1, -drag.x / 80) : 0 }}>PASS</div>
              <div className="card-photo">
                <PhotoCarousel photos={top.photos} name={top.name} className="card-carousel" />
              </div>
              <div className="card-body">
                <div className="card-title">
                  {top.name}, {top.age}
                  {top.online && <span className="online-dot" title="Active now" />}
                </div>
                <div className="card-city">
                  {top.online && <span className="online-text">Active now · </span>}
                  {top.distance_km != null && <span className="distance">{top.distance_km} km away</span>}
                  {top.city && <span> · 📍 {top.city}</span>}
                  {topGender && <span className="gender-pill">{topGender}</span>}
                </div>
                <button
                  className="card-safety"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => { e.stopPropagation(); setSafetyFor(top); }}
                  aria-label="Safety options"
                >⋮</button>
                {top.bio && <p className="card-bio">{top.bio}</p>}
                {top.interests?.length > 0 && (
                  <div className="chips">{top.interests.map((i) => <span key={i} className="chip">{i}</span>)}</div>
                )}
                <button
                  className="card-profile-link"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => { e.stopPropagation(); onOpenProfile(top, 'discover'); }}
                >View full profile <span aria-hidden="true">↗</span></button>
              </div>
            </div>
          </div>
          <div className="actions">
            <button className="btn-pass" onClick={() => swipe('pass')} disabled={quota.remaining === 0} aria-label="Pass">×</button>
            <button className="btn-like" onClick={() => swipe('like')} disabled={quota.remaining === 0} aria-label="Like">✦</button>
          </div>
          <p className="hint">{quota.remaining === 0 ? 'Your daily allowance has been reached' : 'Move through profiles at your own pace'}</p>
          {safetyFor && (
            <SafetySheet
              user={safetyFor}
              onClose={() => setSafetyFor(null)}
              onBlocked={() => {
                const blockedId = safetyFor.id;
                setSafetyFor(null);
                setUsers((list) => list.filter((u) => u.id !== blockedId));
              }}
            />
          )}
        </>
      )}

    </div>
  );
}

// ---------------- Nearby ----------------
function NearbyScreen({ me, onOpenProfile, onGoProfile }) {
  const [distance, setDistance] = useState(50);
  const [profiles, setProfiles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try { setProfiles(await api.nearby({ distance })); }
    catch (e) { setError(e.message); }
    finally { setLoading(false); }
  }, [distance]);
  useEffect(() => { load(); }, [load]);

  return (
    <div className="nearby-screen">
      <div className="discover-head">
        <div><h2>Nearby</h2><small className="nearby-location">{me.city ? `Around ${me.city}` : 'People close to you'}</small></div>
        <button className="btn-ghost btn-small" onClick={load} disabled={loading}>↻ Refresh</button>
      </div>
      <div className="nearby-distance-control">
        <label htmlFor="nearby-distance">Within</label>
        <select id="nearby-distance" value={distance} onChange={(e) => setDistance(Number(e.target.value))}>
          {[10, 25, 50, 100, 250].map((km) => <option key={km} value={km}>{km} km</option>)}
        </select>
      </div>
      {me.lat == null || me.lng == null ? (
        <div className="empty">
          <div className="empty-emoji">⌖</div>
          <h3>Add your location</h3>
          <p>Set your suburb or use your current location to see people nearby.</p>
          <button className="btn-primary" onClick={onGoProfile}>Set my location</button>
        </div>
      ) : error ? <div className="error">{error}</div> : loading ? (
        <div className="empty">Finding people nearby…</div>
      ) : !profiles.length ? (
        <div className="empty"><div className="empty-emoji">⌖</div><h3>No one nearby just yet</h3><p>Try a wider radius or check back later.</p></div>
      ) : (
        <>
          <p className="search-count">{profiles.length} {profiles.length === 1 ? 'person' : 'people'} nearby</p>
          <div className="search-grid nearby-grid">
            {profiles.map((user) => (
              <button key={user.id} className="search-card" onClick={() => onOpenProfile(user, 'nearby')}>
                <div className="search-card-photo">
                  {user.avatar_url ? <img src={user.avatar_url} alt={user.name} /> : <div className="search-card-initial">{user.name?.[0] || '?'}</div>}
                  {user.my_action === 'like' && <span className="search-badge liked">✦</span>}
                  <span className="search-distance">{user.distance_km} km</span>
                </div>
                <div className="search-card-body">
                  <div className="search-card-name">{user.name}, {user.age}</div>
                  {user.city && <div className="search-card-city">📍 {user.city}</div>}
                  {user.interests?.length > 0 && <div className="search-card-tags">{user.interests.slice(0, 2).map((interest) => <span key={interest} className="tag-muted">{interest}</span>)}</div>}
                </div>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function MatchCelebration({ me, user, onClose, onMessage, onViewProfile }) {
  if (!user) return null;
  return (
    <div className="match-celebration-overlay" onClick={onClose}>
      <section className="match-celebration" role="dialog" aria-modal="true" aria-labelledby="match-celebration-title" onClick={(e) => e.stopPropagation()}>
        <button className="match-celebration-close" onClick={onClose} aria-label="Close connection notice">×</button>
        <div className="match-eyebrow">THE VIBE IS MUTUAL</div>
        <h2 id="match-celebration-title">You two clicked.</h2>
        <div className="match-portrait-pair">
          <div className="match-portrait match-portrait-me"><Avatar user={me} size={98} /></div>
          <span className="match-connector" aria-hidden="true">&amp;</span>
          <button className="match-portrait match-portrait-them" onClick={onViewProfile} aria-label={`View ${user.name}'s profile`}><Avatar user={user} size={98} /></button>
        </div>
        <p className="match-caption">You and <strong>{user.name}</strong> are both interested.</p>
        <p className="match-subcaption">Now see where the conversation goes.</p>
        <button className="btn-primary btn-block match-message-button" onClick={onMessage}>Say hello</button>
        <button className="btn-ghost btn-block" onClick={onViewProfile}>View {user.name}'s profile</button>
        <button className="match-keep-going" onClick={onClose}>Continue browsing</button>
      </section>
    </div>
  );
}

// ---------------- Search (browse) ----------------
function SearchScreen({ me, onOpenProfile }) {
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [popular, setPopular] = useState([]);
  const [filters, setFilters] = useState({
    minAge: 18,
    maxAge: 99,
    distance: 100,
    interests: [],
    sort: 'distance',
    online: false,
  });
  const [draft, setDraft] = useState(filters);

  // debounce the search box
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    api.interests().then(setPopular).catch(() => {});
  }, []);

  const load = useCallback(async () => {
    const term = debouncedQ.trim();
    if (term.length < 2) {
      setResults([]);
      setError('');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const params = {
        minAge: filters.minAge,
        maxAge: filters.maxAge,
        distance: filters.distance,
        sort: filters.sort,
        q: term,
      };
      if (filters.interests.length) params.interests = filters.interests.join(',');
      if (filters.online) params.online = '1';
      setResults(await api.search(params));
    } catch (e) {
      setError(e.message);
    }
    setLoading(false);
  }, [debouncedQ, filters]);

  useEffect(() => { load(); }, [load]);

  const toggleInterest = (name) => {
    setFilters((f) => ({
      ...f,
      interests: f.interests.includes(name)
        ? f.interests.filter((i) => i !== name)
        : [...f.interests, name],
    }));
  };

  const activeFilterCount =
    (filters.minAge !== 18 ? 1 : 0) +
    (filters.maxAge !== 99 ? 1 : 0) +
    (filters.distance !== 100 ? 1 : 0) +
    filters.interests.length +
    (filters.online ? 1 : 0);

  return (
    <div className="search-screen">
      <div className="discover-head">
        <h2>Search</h2>
        <button className="btn-ghost btn-small" onClick={() => { setDraft(filters); setShowFilters((s) => !s); }}>
          ⚙ Filters{activeFilterCount ? ` (${activeFilterCount})` : ''}
        </button>
      </div>

      <div className="search-box">
        <span className="search-icon">🔍</span>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search names, interests, suburbs…"
          aria-label="Search users"
        />
        {q && <button className="search-clear" onClick={() => setQ('')} aria-label="Clear search">✕</button>}
      </div>

      {showFilters && (
        <div className="filters">
          <label>Max distance: <strong>{draft.distance} km</strong></label>
          <input type="range" min="1" max="100" value={draft.distance}
            onChange={(e) => setDraft({ ...draft, distance: +e.target.value })} />
          <div className="form-row">
            <label>Age from<input type="number" min="18" max="99" value={draft.minAge}
              onChange={(e) => setDraft({ ...draft, minAge: +e.target.value })} /></label>
            <label>Age to<input type="number" min="18" max="99" value={draft.maxAge}
              onChange={(e) => setDraft({ ...draft, maxAge: +e.target.value })} /></label>
          </div>
          <label className="checkbox-row">
            <input type="checkbox" checked={draft.online}
              onChange={(e) => setDraft({ ...draft, online: e.target.checked })} />
            <span>Online now only</span>
          </label>
          <div className="sort-row">
            <span className="sort-label">Sort by</span>
            <div className="sort-pills">
              {[['distance', 'Nearest'], ['active', 'Active'], ['new', 'Newest']].map(([key, label]) => (
                <button key={key} className={'sort-pill' + (draft.sort === key ? ' on' : '')}
                  onClick={() => setDraft({ ...draft, sort: key })}>{label}</button>
              ))}
            </div>
          </div>
          <button className="btn-primary btn-block" onClick={() => { setFilters(draft); setShowFilters(false); }}>
            Apply filters
          </button>
        </div>
      )}

      {popular.length > 0 && (
        <div className="interest-chips">
          <span className="interest-chips-label">Interests</span>
          <div className="chips chips-wrap">
            {popular.map((i) => (
              <button
                key={i.name}
                className={'chip chip-btn' + (filters.interests.includes(i.name) ? ' on' : '')}
                onClick={() => toggleInterest(i.name)}
              >
                {i.name}
              </button>
            ))}
          </div>
          {filters.interests.length > 0 && (
            <button className="clear-interests" onClick={() => setFilters((f) => ({ ...f, interests: [] }))}>
              Clear interests
            </button>
          )}
        </div>
      )}

      {error && <div className="error">{error}</div>}

      {debouncedQ.trim().length < 2 ? (
        <div className="empty">
          <div className="empty-emoji">🔍</div>
          <h3>Find someone</h3>
          <p>Type at least 2 characters — a name, suburb or interest.</p>
        </div>
      ) : loading ? (
        <div className="empty">Searching…</div>
      ) : !results.length ? (
        <div className="empty">
          <div className="empty-emoji">🔍</div>
          <h3>No one found</h3>
          <p>Try widening the distance, clearing interests, or searching a different name or suburb.</p>
        </div>
      ) : (
        <>
          <p className="search-count">{results.length} {results.length === 1 ? 'person' : 'people'} found</p>
          <div className="search-grid">
            {results.map((u) => (
              <button key={u.id} className={'search-card' + (u.my_action === 'pass' ? ' passed' : '')} onClick={() => onOpenProfile(u)}>
                <div className="search-card-photo">
                  {u.avatar_url
                    ? <img src={u.avatar_url} alt={u.name} />
                    : <div className="search-card-initial">{u.name[0]}</div>}
                  {u.online && <span className="online-dot search-online" title="Active now" />}
                  {u.my_action === 'like' && <span className="search-badge liked">✦</span>}
                  {u.my_action === 'pass' && <span className="search-badge passed">✕</span>}
                  {u.distance_km != null && <span className="search-distance">{u.distance_km} km</span>}
                </div>
                <div className="search-card-body">
                  <div className="search-card-name">{u.name}, {u.age}</div>
                  {u.city && <div className="search-card-city">📍 {u.city}</div>}
                  {u.shared_interests.length > 0 ? (
                    <div className="search-card-tags">
                      {u.shared_interests.slice(0, 2).map((i) => (
                        <span key={i} className="tag-match">{i}</span>
                      ))}
                    </div>
                  ) : u.interests.length > 0 ? (
                    <div className="search-card-tags">
                      {u.interests.slice(0, 2).map((i) => (
                        <span key={i} className="tag-muted">{i}</span>
                      ))}
                    </div>
                  ) : null}
                </div>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ---------------- Public profile sheet (opened from search) ----------------
function ProfileSheet({ user, onClose, onLike, onPass, onMessage, busy, unmatchedMessagesRemaining = 0 }) {
  const [idx, setIdx] = useState(0);
  const displayGender = formatGender(user.gender);
  const publicPhotos = user.photos && user.photos.length ? user.photos : [];
  const privatePhotos = (user.private_photos || []).map((photo) => photo.url).filter(Boolean);
  const photos = [...publicPhotos, ...privatePhotos];
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="profile-sheet" onClick={(e) => e.stopPropagation()}>
        <button className="sheet-close" onClick={onClose} aria-label="Close">✕</button>

        <div className="sheet-photo">
          {photos.length ? (
            <PhotoCarousel photos={photos} name={user.name} privateStartIndex={privatePhotos.length ? publicPhotos.length : -1} />
          ) : (
            <div className="carousel carousel-empty"><div className="carousel-initial">{user.name[0]}</div></div>
          )}
        </div>

        <div className="sheet-info">
          <div className="sheet-name">
            {user.name}, {user.age}
            {user.online && <span className="online-text sheet-active"> · Active now</span>}
          </div>
          <div className="sheet-meta">
            {displayGender && <span className="gender-pill">{displayGender}</span>}
            {user.distance_km != null && <span>{user.distance_km} km away</span>}
            {user.city && <span>📍 {user.city}</span>}
          </div>
          {user.bio && <p className="sheet-bio">{user.bio}</p>}
          {user.interests?.length > 0 && (
            <div className="chips chips-wrap">
              {user.interests.map((i) => <span key={i} className="chip">{i}</span>)}
            </div>
          )}
        </div>

        <div className="sheet-actions">
          {user._source === 'match' || user.is_match ? (
            <button className="btn-primary btn-block" onClick={onMessage}>Open your chat with {user.name}</button>
          ) : (
            <>
              {user._source === 'discover' && <div className="sheet-liked-state">Close this profile to keep swiping.</div>}
              {user.my_action === 'like' && <div className="sheet-liked-state">You&rsquo;ve expressed interest in {user.name}.</div>}
              <button className="btn-primary btn-block" onClick={onMessage} disabled={unmatchedMessagesRemaining <= 0}>
                {unmatchedMessagesRemaining > 0 ? `Message · ${unmatchedMessagesRemaining} free left` : 'Free messages used — match to chat'}
              </button>
              {unmatchedMessagesRemaining <= 0 && <small className="message-limit-hint">Like each other to unlock unlimited chat.</small>}
              {user._source !== 'discover' && user.my_action !== 'like' && (
                <div className="sheet-like-actions">
                  <button className="btn-pass" onClick={onPass} disabled={busy} aria-label="Pass">✕</button>
                  <button className="btn-like" onClick={onLike} disabled={busy} aria-label="Like">✦</button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------- Safety: block & report ----------------
const REPORT_REASONS = ['Fake profile / catfish', 'Inappropriate photos', 'Harassment or abuse', 'Spam or scam', 'Underage', 'Something else'];

function SafetySheet({ user, onClose, onBlocked }) {
  const [mode, setMode] = useState('menu'); // menu | report
  const [reason, setReason] = useState(REPORT_REASONS[0]);
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);

  const block = async () => {
    if (!window.confirm(`Block ${user.name}? They will disappear from your matches and you won't see each other again.`)) return;
    setBusy(true);
    try {
      await api.block(user.id);
      onBlocked();
    } catch (e) {
      alert(e.message);
      setBusy(false);
    }
  };

  const report = async () => {
    setBusy(true);
    try {
      await api.report(user.id, reason, details);
      alert('Thanks — our team will review this report.');
      onClose();
    } catch (e) {
      alert(e.message);
    }
    setBusy(false);
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sheet" onClick={(e) => e.stopPropagation()}>
        <h3 style={{ marginTop: 0 }}>{mode === 'menu' ? `Safety options` : `Report ${user.name}`}</h3>
        {mode === 'menu' ? (
          <>
            <button className="btn-ghost btn-block" onClick={() => setMode('report')}>⚠️ Report {user.name}</button>
            <button className="btn-danger btn-block" onClick={block} disabled={busy}>
              🚫 Block {user.name}
            </button>
            <button className="btn-ghost btn-block" onClick={onClose}>Cancel</button>
          </>
        ) : (
          <>
            <div className="form" style={{ textAlign: 'left' }}>
              <label>Reason
                <select value={reason} onChange={(e) => setReason(e.target.value)}>
                  {REPORT_REASONS.map((r) => <option key={r}>{r}</option>)}
                </select>
              </label>
              <label>Details (optional)
                <textarea rows="3" value={details} onChange={(e) => setDetails(e.target.value)} placeholder="Anything that helps us review this" />
              </label>
            </div>
            <button className="btn-primary btn-block" onClick={report} disabled={busy}>{busy ? 'Sending…' : 'Submit report'}</button>
            <button className="btn-ghost btn-block" onClick={() => setMode('menu')}>Back</button>
          </>
        )}
      </div>
    </div>
  );
}

// ---------------- Likes (premium teaser) ----------------
function LikesScreen({ onGoDiscover, incomingLikes = 0 }) {
  const likeCount = Math.max(0, Number(incomingLikes) || 0);
  if (!likeCount) {
    return (
      <div className="empty">
        <div className="empty-emoji">✧</div>
        <h3>No new interest yet</h3>
        <p>When someone likes your profile, you&rsquo;ll find them here.</p>
        <button className="btn-primary" style={{ marginTop: 14 }} onClick={onGoDiscover}>Explore profiles</button>
      </div>
    );
  }

  return (
    <section className="likes-teaser" aria-labelledby="likes-teaser-title">
      <h2 className="screen-title" id="likes-teaser-title">Likes you</h2>
      <p className="likes-teaser-count">You have <strong>{likeCount}</strong> {likeCount === 1 ? 'like' : 'likes'} waiting.</p>
      <div className="likes-teaser-grid" aria-hidden="true">
        {Array.from({ length: Math.min(likeCount, 3) }, (_, index) => (
          <div className="likes-teaser-card" key={index}>
            <div className="likes-teaser-avatar"><span /></div>
            <div className="likes-teaser-lines"><i /><i /><i /></div>
            <span className="likes-teaser-lock">🔒</span>
          </div>
        ))}
      </div>
      <div className="likes-teaser-note">
        <strong>See who’s interested</strong>
        <span>Likes You will be a premium feature. Names and photos stay hidden for now.</span>
      </div>
      <button className="btn-primary" style={{ marginTop: 16 }} onClick={onGoDiscover}>Explore profiles</button>
    </section>
  );
}

// ---------------- Matches ----------------
function MatchesScreen({ matches, onOpenChat, onOpenProfile, onDeleteConversation, isAdmin = false }) {
  if (!matches.length) {
    return (
      <div className="empty">
        <div className="empty-emoji">◌</div>
        <h3>No chats yet</h3>
        <p>{isAdmin ? 'Admin accounts can message unmatched members without the daily allowance. Chats and mutual matches will show up here.' : 'You get 3 free messages to unmatched people every rolling 24 hours. Chats and mutual matches will show up here.'}</p>
      </div>
    );
  }
  return (
    <div className="matches-list">
      <h2 className="screen-title">Chats &amp; matches</h2>
      {matches.map((m) => (
        <div key={m.id} className="match-row">
          <button className="match-row-profile" onClick={() => onOpenProfile(m, m.is_match ? 'match' : 'nearby')} aria-label={`View ${m.name}'s profile`}>
            <span className="match-avatar-wrap">
              <Avatar user={m} size={56} />
              {m.online && <span className="online-dot match-online" title="Active now" />}
            </span>
          </button>
          <button className="match-row-chat" onClick={() => onOpenChat(m.id)} aria-label={`Open chat with ${m.name}`}>
            <span className="match-info">
              <span className="match-name">{m.name}, {m.age}<small className="chat-type-label">{m.is_match ? 'MATCH' : 'INTRO'}</small></span>
              <span className="match-preview">
                {m.last_message ? (m.last_message.from_me ? 'You: ' : '') + m.last_message.text : 'Say hello! 👋'}
              </span>
            </span>
          </button>
          <div className="match-side">
            {m.last_message && <span className="match-time">{timeAgo(m.last_message.created_at)}</span>}
            {m.unread > 0 && <span className="badge">{m.unread}</span>}
            <button className="match-profile-link" onClick={() => onOpenProfile(m, m.is_match ? 'match' : 'nearby')}>Profile</button>
            <button className="match-delete" onClick={() => onDeleteConversation?.(m.id, m.name)}>Delete</button>
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------------- Public chat rooms ----------------
function ChatRoomsScreen({ socket, me }) {
  const [rooms, setRooms] = useState([]);
  const [selectedRoom, setSelectedRoom] = useState(null);
  const [messages, setMessages] = useState([]);
  const [roomName, setRoomName] = useState('');
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const bottomRef = useRef(null);

  const loadRooms = async () => {
    try { setRooms(await api.chatRooms()); }
    catch (err) { setError(err.message || 'Could not load chat rooms.'); }
    finally { setLoading(false); }
  };

  useEffect(() => { loadRooms(); }, []);

  useEffect(() => {
    if (!socket) return undefined;
    const refresh = () => loadRooms();
    socket.on('chat-rooms:changed', refresh);
    return () => socket.off('chat-rooms:changed', refresh);
  }, [socket]);

  useEffect(() => {
    if (!socket) return undefined;
    const receive = (message) => {
      if (Number(message.room_id) !== Number(selectedRoom?.id)) return;
      setMessages((current) => current.some((item) => Number(item.id) === Number(message.id))
        ? current
        : [...current, message]);
    };
    socket.on('chat-room:message', receive);
    return () => socket.off('chat-room:message', receive);
  }, [socket, selectedRoom?.id]);

  useEffect(() => {
    if (!socket || !selectedRoom) return undefined;
    const roomId = selectedRoom.id;
    let active = true;
    setMessages([]);
    setError('');
    const join = () => socket.emit('chat-room:join', { roomId }, (result) => {
      if (!active) return;
      if (!result?.ok) {
        setError(result?.error || 'Could not join this room.');
        return;
      }
      setMessages((current) => {
        const combined = new Map(result.messages.map((message) => [Number(message.id), message]));
        current.forEach((message) => combined.set(Number(message.id), message));
        return [...combined.values()].sort((a, b) => Number(a.id) - Number(b.id));
      });
    });
    socket.on('connect', join);
    if (socket.connected) join();
    return () => {
      active = false;
      socket.off('connect', join);
      if (socket.connected) socket.emit('chat-room:leave', { roomId });
    };
  }, [socket, selectedRoom?.id]);

  useEffect(() => { bottomRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [messages]);

  const createRoom = async (event) => {
    event.preventDefault();
    const name = roomName.trim();
    if (!name || creating) return;
    setCreating(true);
    setError('');
    try {
      const created = await api.createChatRoom(name);
      setRooms((current) => [...current, { ...created, creator_name: me?.name || 'You', message_count: 0 }]);
      setRoomName('');
      setSelectedRoom(created);
    } catch (err) { setError(err.message || 'Could not create this room.'); }
    finally { setCreating(false); }
  };

  const sendMessage = (event) => {
    event.preventDefault();
    const value = text.trim();
    if (!value || !selectedRoom || !socket || sending) return;
    setSending(true);
    setError('');
    socket.emit('chat-room:send', { roomId: selectedRoom.id, text: value }, (result) => {
      setSending(false);
      if (result?.error) setError(result.error);
      else setText('');
    });
  };

  if (selectedRoom) {
    return (
      <section className="chat-rooms-screen">
        <div className="room-chat-header">
          <button type="button" className="btn-ghost" onClick={() => setSelectedRoom(null)}>← Rooms</button>
          <div><h2>{selectedRoom.name}</h2><p>Public room · anyone can join</p></div>
        </div>
        {error && <p className="room-error" role="alert">{error}</p>}
        <div className="room-messages" aria-live="polite">
          {messages.length === 0 && <p className="room-empty">You’re in. Say hello to get the conversation started.</p>}
          {messages.map((message) => {
            const own = Number(message.sender_id) === Number(me?.id);
            return (
              <article className={`room-message${own ? ' own' : ''}`} key={message.id}>
                <div className="room-message-meta"><strong>{own ? 'You' : message.sender_name}</strong><time dateTime={message.created_at}>{new Date(message.created_at).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', timeZone: 'Australia/Melbourne' })}</time></div>
                <p>{message.text}</p>
              </article>
            );
          })}
          <div ref={bottomRef} />
        </div>
        <form className="room-composer" onSubmit={sendMessage}>
          <input value={text} onChange={(event) => setText(event.target.value)} maxLength={2000} placeholder={`Message ${selectedRoom.name}…`} aria-label="Room message" />
          <button className="btn-primary" disabled={!text.trim() || sending || !socket}>{sending ? 'Sending…' : 'Send'}</button>
        </form>
      </section>
    );
  }

  return (
    <section className="chat-rooms-screen">
      <h2 className="screen-title">Chat rooms</h2>
      <p className="rooms-intro">Join a public room and chat live with whoever’s there.</p>
      {error && <p className="room-error" role="alert">{error}</p>}
      <form className="room-create-form" onSubmit={createRoom}>
        <label htmlFor="new-chat-room">Create a room</label>
        <div><input id="new-chat-room" value={roomName} onChange={(event) => setRoomName(event.target.value)} maxLength={40} minLength={2} placeholder="Give your room a name" /><button className="btn-primary" disabled={creating || roomName.trim().length < 2}>{creating ? 'Creating…' : 'Create'}</button></div>
        <small>Room names are public. You can create up to 10 rooms.</small>
      </form>
      <div className="chat-room-list">
        {loading ? <p className="room-empty">Loading rooms…</p> : rooms.length === 0 ? <p className="room-empty">No rooms yet. Create one to get started.</p> : rooms.map((room) => (
          <button type="button" className="chat-room-card" key={room.id} onClick={() => { setError(''); setSelectedRoom(room); }}>
            <span className="chat-room-icon" aria-hidden="true">#</span>
            <span className="chat-room-copy"><strong>{room.name}</strong><small>Created by {room.creator_name || 'KRAVE'} · {room.message_count || 0} messages</small></span>
            <span className="chat-room-join">Join →</span>
          </button>
        ))}
      </div>
    </section>
  );
}

// ---------------- Chat ----------------
function ChatScreen({ userId, socket, me, onBack, onQuotaChange, onOpenProfile, onDeleteConversation }) {
  const [data, setData] = useState({ user: null, messages: [], is_match: false, unmatched_messages: { remaining: me?.unmatched_messages_remaining ?? 3 } });
  const [text, setText] = useState('');
  const [typing, setTyping] = useState(false);
  const [safety, setSafety] = useState(false);
  const [imageBusy, setImageBusy] = useState(false);
  const [deletingMessageId, setDeletingMessageId] = useState(null);
  const [imageStorageEnabled, setImageStorageEnabled] = useState(false);
  const imageInputRef = useRef(null);
  const bottomRef = useRef(null);
  const typingTimeout = useRef(null);

  useEffect(() => {
    getRuntimeConfig().then((config) => setImageStorageEnabled(config.privateMediaEnabled === true));
  }, []);

  const refreshConversation = useCallback(async () => {
    try {
      const conversation = await api.conversation(userId);
      setData(conversation);
      onQuotaChange?.({ unmatched_messages_remaining: conversation.unmatched_messages?.remaining });
    } catch { /* keep the current conversation if a refresh fails */ }
  }, [userId, onQuotaChange]);

  useEffect(() => { refreshConversation(); }, [refreshConversation]);

  useEffect(() => {
    if (!socket) return;
    const onMsg = (msg) => {
      if (msg.conversationWith === userId || msg.sender_id === userId || msg.receiver_id === userId) {
        setData((d) => d.messages.some((message) => Number(message.id) === Number(msg.id))
          ? d
          : { ...d, messages: [...d.messages, msg] });
      }
    };
    const onTyping = ({ fromUserId, isTyping }) => {
      if (fromUserId === userId) setTyping(isTyping);
    };
    const onDeleted = ({ messageId, conversationWith }) => {
      if (Number(conversationWith) === Number(userId)) {
        setData((d) => ({ ...d, messages: d.messages.filter((message) => Number(message.id) !== Number(messageId)) }));
      }
    };
    const onCleared = ({ otherUserId }) => {
      if (Number(otherUserId) === Number(userId)) setData((d) => ({ ...d, messages: [] }));
    };
    socket.on('message:new', onMsg);
    socket.on('connect', refreshConversation);
    socket.on('typing', onTyping);
    socket.on('message:deleted', onDeleted);
    socket.on('conversation:cleared', onCleared);
    return () => {
      socket.off('message:new', onMsg);
      socket.off('connect', refreshConversation);
      socket.off('typing', onTyping);
      socket.off('message:deleted', onDeleted);
      socket.off('conversation:cleared', onCleared);
    };
  }, [socket, userId, refreshConversation]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [data.messages, typing]);

  const canSend = me?.is_admin || data.is_match || (data.unmatched_messages?.remaining ?? 0) > 0;
  const updateQuota = (quota) => {
    if (!quota || !Number.isFinite(quota.remaining)) return;
    setData((d) => ({ ...d, unmatched_messages: quota }));
    onQuotaChange?.({ unmatched_messages_remaining: quota.remaining, unmatched_messages_reset_at: quota.resetAt });
  };
  const deleteMessage = async (message) => {
    if (!window.confirm('Remove this message from your inbox? The other person will still have their copy.')) return;
    setDeletingMessageId(message.id);
    try {
      await api.deleteMessage(userId, message.id);
      setData((d) => ({ ...d, messages: d.messages.filter((item) => Number(item.id) !== Number(message.id)) }));
    } catch (error) {
      alert(error.message || 'Could not delete this message.');
    } finally {
      setDeletingMessageId(null);
    }
  };
  const send = async () => {
    const t = text.trim();
    if (!t || !canSend) return;
    setText('');
    if (!socket?.connected) {
      try {
        const sent = await api.sendMessage(userId, t);
        setData((d) => ({ ...d, is_match: sent.is_match, messages: [...d.messages, sent, ...(sent.ai_reply ? [sent.ai_reply] : [])] }));
        updateQuota(sent.unmatched_messages);
      } catch (err) {
        setText(t);
        if (err.data?.unmatched_messages) updateQuota(err.data.unmatched_messages);
        alert(err.message);
      }
      return;
    }
    socket.emit('message:send', { toUserId: userId, text: t }, (res) => {
      if (res?.unmatched_messages) updateQuota(res.unmatched_messages);
      if (res?.is_match) setData((d) => ({ ...d, is_match: true }));
      if (res?.error) {
        setText(t);
        alert(res.error);
      }
    });
    socket.emit('typing', { toUserId: userId, isTyping: false });
  };

  const sendImage = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file || !canSend || imageBusy || !imageStorageEnabled) return;
    setImageBusy(true);
    try {
      const dataUrl = await fileToDataUrl(file);
      const sent = await api.sendImageMessage(userId, dataUrl, text.trim());
      setText('');
      setData((d) => ({ ...d, is_match: sent.is_match, messages: [...d.messages, sent, ...(sent.ai_reply ? [sent.ai_reply] : [])] }));
      updateQuota(sent.unmatched_messages);
    } catch (err) {
      if (err.data?.unmatched_messages) updateQuota(err.data.unmatched_messages);
      alert(err.message);
    }
    setImageBusy(false);
  };

  const onChange = (e) => {
    setText(e.target.value);
    if (canSend) socket?.emit('typing', { toUserId: userId, isTyping: true });
    clearTimeout(typingTimeout.current);
    if (canSend) typingTimeout.current = setTimeout(() => socket?.emit('typing', { toUserId: userId, isTyping: false }), 1500);
  };

  const other = data.user;
  return (
    <div className="chat-screen">
      <div className="chat-header">
        <button className="btn-ghost btn-small" onClick={onBack}>← Back</button>
        {other && (
          <>
            <Avatar user={other} size={40} />
            <div className="chat-header-info">
              <button type="button" className="chat-header-name chat-header-profile-link" onClick={() => onOpenProfile?.(other, 'chat')} aria-label={`View ${other.name}'s profile`}>{other.name}, {other.age}</button>
              <div className="chat-header-sub">
                {typing ? 'typing…' : data.is_match ? (other.online ? 'Active now · unlimited chat' : `${other.city || 'Matched'} · unlimited chat`) : me?.is_admin ? 'Admin · unlimited messaging' : 'Intro chat · 3 free unmatched messages per 24 hours'}
              </div>
            </div>
            <button type="button" className="chat-delete" onClick={() => onDeleteConversation?.(userId, other.name)} aria-label={`Delete conversation with ${other.name}`} title="Delete conversation">Delete</button>
            <button className="safety-btn" onClick={() => setSafety(true)} aria-label="Safety options">⋮</button>
          </>
        )}
      </div>
      {safety && other && (
        <SafetySheet
          user={other}
          onClose={() => setSafety(false)}
          onBlocked={() => { setSafety(false); onBack(); }}
        />
      )}
      <div className="chat-messages">
        {data.messages.map((m) => (
          <div key={m.id} className={`bubble-row ${m.sender_id === userId ? 'other' : 'mine'}`}>
            <div className="bubble">
              {m.image_url && <ProtectedImage className="chat-image" src={m.image_url} alt="Image sent in chat" loading="lazy" />}
              {m.text && <div className="bubble-caption">{m.text}</div>}
              <button type="button" className="message-delete" onClick={() => deleteMessage(m)} disabled={deletingMessageId === m.id} aria-label="Delete message from your inbox" title="Delete message from your inbox">×</button>
              <div className="bubble-time">{fmtTime(m.created_at)}</div>
            </div>
          </div>
        ))}
        {typing && <div className="typing-dots"><span /><span /><span /></div>}
        <div ref={bottomRef} />
      </div>
      {!data.is_match && !me?.is_admin && (
        <div className={`message-quota-note ${canSend ? '' : 'exhausted'}`}>
          {canSend
            ? `${data.unmatched_messages?.remaining} free unmatched message${data.unmatched_messages?.remaining === 1 ? '' : 's'} left in your rolling 24-hour allowance.`
            : `Free messages used. Match with ${other?.name || 'this person'} to keep chatting.${data.unmatched_messages?.resetAt ? ` A free message opens in ${timeLeft(data.unmatched_messages.resetAt)}.` : ''}`}
        </div>
      )}
      <div className="chat-input">
        <input ref={imageInputRef} className="hidden-input" type="file" accept="image/*" onChange={sendImage} />
        <button type="button" className="chat-attach" onClick={() => imageInputRef.current?.click()} disabled={!canSend || imageBusy || !imageStorageEnabled} aria-label="Attach an image" title={imageStorageEnabled ? 'Attach an image' : 'Private image storage is not configured'}>{imageBusy ? '…' : '＋'}</button>
        <input
          value={text}
          onChange={onChange}
          onKeyDown={(e) => e.key === 'Enter' && send()}
          placeholder={canSend ? 'Type a message…' : 'Match to continue chatting'}
          disabled={!canSend || imageBusy}
        />
        <button className="btn-primary" onClick={send} disabled={!canSend || imageBusy}>Send</button>
      </div>
    </div>
  );
}

function decodeVapidKey(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

function NotificationSettings({ onPreferencesChange }) {
  const [config, setConfig] = useState(null);
  const [configLoadError, setConfigLoadError] = useState(false);
  const [preferences, setPreferences] = useState({ inApp: true, email: false });
  const [emailAvailable, setEmailAvailable] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const supported = typeof window !== 'undefined'
    && 'Notification' in window
    && 'serviceWorker' in navigator
    && 'PushManager' in window;

  useEffect(() => {
    let alive = true;
    // Keep push availability independent from preferences and service-worker
    // status: a failure in either must not make configured VAPID look disabled.
    api.pushConfig().then((nextConfig) => {
      if (alive) {
        setConfig(nextConfig);
        setConfigLoadError(false);
      }
    }).catch(() => {
      if (alive) {
        setConfig(null);
        setConfigLoadError(true);
      }
    });
    api.notificationPreferences().then(async (prefs) => {
      if (!alive) return;
      setPreferences({ inApp: prefs.inApp, email: prefs.email });
      setEmailAvailable(prefs.emailAvailable);
      const registration = supported ? await navigator.serviceWorker.ready.catch(() => null) : null;
      const subscription = registration?.pushManager
        ? await registration.pushManager.getSubscription().catch(() => null)
        : null;
      if (alive) setSubscribed(Boolean(subscription) && Boolean(prefs.push) && Boolean(prefs.pushSubscribed));
    }).catch(() => {});
    return () => { alive = false; };
  }, [supported]);

  const savePreferences = async (next) => {
    setBusy(true);
    setMessage('');
    try {
      const saved = await api.updateNotificationPreferences(next);
      const updated = { ...preferences, ...saved };
      setPreferences(updated);
      onPreferencesChange?.(updated);
      setMessage('Notification preferences saved.');
    } catch (error) {
      setMessage(error.message || 'Could not save notification preferences.');
    }
    setBusy(false);
  };

  const enablePush = async () => {
    setBusy(true);
    setMessage('');
    try {
      if (!supported) throw new Error('Push notifications are not supported by this browser.');
      if (configLoadError) throw new Error('Could not check push setup. Reload KRAVE and try again.');
      if (!config) throw new Error('Checking push setup. Please try again in a moment.');
      if (!config.enabled || !config.publicKey) throw new Error('Browser push is not configured on the KRAVE server yet.');
      if (Notification.permission === 'denied') throw new Error('Notifications are blocked in browser settings. Allow them for KRAVE, then try again.');
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') throw new Error('Allow notifications in the browser prompt to enable push alerts.');
      const registration = await navigator.serviceWorker.ready;
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeVapidKey(config.publicKey) });
      }
      await api.subscribePush(subscription.toJSON());
      setSubscribed(true);
      setMessage('Push notifications are on for this device.');
    } catch (error) {
      setMessage(error.message || 'Could not enable push notifications.');
    }
    setBusy(false);
  };

  const disablePush = async () => {
    setBusy(true);
    setMessage('');
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await api.unsubscribePush(subscription.endpoint);
        await subscription.unsubscribe();
      }
      setSubscribed(false);
      setMessage('Push notifications are off for this device.');
    } catch (error) {
      setMessage(error.message || 'Could not turn off push notifications.');
    }
    setBusy(false);
  };

  const iosDevice = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/i.test(navigator.userAgent);
  return (
    <section className="notification-settings" aria-labelledby="notification-settings-title">
      <div className="notification-settings-heading">
        <h3 id="notification-settings-title">Notifications</h3>
        <p>Choose how KRAVE reaches you about messages, matches, and admin safety reports.</p>
      </div>
      <label className="notification-option">
        <input type="checkbox" checked={preferences.inApp} onChange={(e) => savePreferences({ ...preferences, inApp: e.target.checked })} disabled={busy} />
        <span><strong>In-app alerts</strong><small>Show live message and safety-report alerts while KRAVE is open. Match celebrations still appear when you make a match.</small></span>
      </label>
      <label className="notification-option">
        <input type="checkbox" checked={subscribed} onChange={(e) => e.target.checked ? enablePush() : disablePush()} disabled={busy} />
        <span><strong>Browser/device push</strong><small>{!supported ? 'Not supported by this browser.' : !config?.enabled ? 'Push setup is pending on the KRAVE server.' : 'Receive message, match, and (for admins) report alerts when KRAVE is in the background.'}</small></span>
      </label>
      <label className="notification-option">
        <input type="checkbox" checked={preferences.email} onChange={(e) => savePreferences({ ...preferences, email: e.target.checked })} disabled={busy} />
        <span><strong>Email notifications</strong><small>{emailAvailable ? 'Generic message, match, and (for admins) report alerts. Limited to one email per alert type every 15 minutes.' : 'Requires a verified email address and configured email delivery.'}</small></span>
      </label>
      {iosDevice && <small className="notification-settings-hint">On iPhone or iPad, add KRAVE to your Home Screen before enabling push.</small>}
      {message && <small className="notification-settings-hint" role="status">{message}</small>}
    </section>
  );
}

// ---------------- Theme settings ----------------
function ThemeSettings({ theme, onThemeChange }) {
  return (
    <section className="theme-settings">
      <div className="theme-settings-heading"><h3>Theme</h3><p>Choose the look for KRAVE on this device.</p></div>
      <div className="theme-options" role="group" aria-label="Choose app theme">
        <button type="button" className={`theme-option ${theme === 'classic' ? 'selected' : ''}`} onClick={() => onThemeChange('classic')} aria-pressed={theme === 'classic'}>
          <span className="theme-preview theme-preview-classic"><i /><i /><i /></span>
          <span><strong>Classic</strong><small>Current dark palette with electric-blue accents</small></span>
          {theme === 'classic' && <span className="theme-selected-mark" aria-hidden="true">✓</span>}
        </button>
        <button type="button" className={`theme-option ${theme === 'neon' ? 'selected' : ''}`} onClick={() => onThemeChange('neon')} aria-pressed={theme === 'neon'}>
          <span className="theme-preview theme-preview-neon"><i /><i /><i /></span>
          <span><strong>Neon club</strong><small>Purple-blue glow with pink-coral highlights</small></span>
          {theme === 'neon' && <span className="theme-selected-mark" aria-hidden="true">✓</span>}
        </button>
      </div>
    </section>
  );
}

// ---------------- Profile ----------------
function ProfileScreen({ me, onUpdate, onLogout, onNotificationPreferencesChange, theme, onThemeChange }) {
  const [legal, setLegal] = useState(null);
  const [maxPhotos, setMaxPhotos] = useState(6);
  const [privateMediaEnabled, setPrivateMediaEnabled] = useState(false);
  const [privatePhotos, setPrivatePhotos] = useState(me.private_photos || []);
  const [privatePhotoBusy, setPrivatePhotoBusy] = useState(false);
  const [privatePhotoError, setPrivatePhotoError] = useState('');
  const privatePhotoRef = useRef(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [supportOpen, setSupportOpen] = useState(false);
  useEffect(() => {
    getRuntimeConfig().then((c) => { if (Number(c.maxPhotos) > 0) setMaxPhotos(Number(c.maxPhotos)); setPrivateMediaEnabled(c.privateMediaEnabled === true); });
  }, []);
  useEffect(() => {
    api.privatePhotos().then((data) => setPrivatePhotos(data.private_photos || [])).catch(() => {});
    api.adminReports().then(() => setIsAdmin(true)).catch(() => setIsAdmin(false));
  }, []);
  const deleteAccount = async () => {
    if (!window.confirm('Delete your account? This removes your profile, photos, likes and messages permanently.')) return;
    if (!window.confirm('Are you sure? This cannot be undone.')) return;
    try { await api.deleteAccount(); onLogout(); }
    catch (err) { alert(err.message); }
  };
  const [form, setForm] = useState({
    name: me.name || '',
    age: me.age || '',
    gender: me.gender || '',
    bio: me.bio || '',
    interests: (me.interests || []).join(', '),
    city: me.city || '',
    lat: me.lat ?? '',
    lng: me.lng ?? '',
    show_me: me.show_me || 'everyone',
    is_hidden_from_discover: Boolean(me.is_hidden_from_discover),
  });
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [photoBusy, setPhotoBusy] = useState(false);
  const [locating, setLocating] = useState(false);
  const [geoStatus, setGeoStatus] = useState('');
  const [passkeys, setPasskeys] = useState([]);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyMessage, setPasskeyMessage] = useState('');
  const [passkeyError, setPasskeyError] = useState('');
  const fileRef = useRef(null);

  const refreshPasskeys = async () => {
    try { setPasskeys(await api.passkeys()); }
    catch (err) { setPasskeyError(err.message); }
  };
  useEffect(() => { refreshPasskeys(); }, []);

  const addPasskey = async () => {
    const label = window.prompt('Give this passkey a name, such as “iPhone” or “Laptop”.');
    if (label === null) return;
    if (!label.trim() || label.trim().length > 60) {
      setPasskeyError('Passkey name must be between 1 and 60 characters.');
      return;
    }
    setPasskeyBusy(true);
    setPasskeyError('');
    setPasskeyMessage('');
    try {
      if (!window.PublicKeyCredential || !window.isSecureContext) throw new Error('Passkeys require a supported browser and a secure connection.');
      const { flowId, options } = await api.passkeyRegistrationOptions();
      const response = await startRegistration({ optionsJSON: options });
      await api.passkeyRegistrationVerify(flowId, response, label.trim());
      setPasskeyMessage('Passkey saved. You can use it to sign in without your password.');
      await refreshPasskeys();
    } catch (err) {
      setPasskeyError(err.name === 'NotAllowedError' ? 'Passkey setup was cancelled or timed out.' : err.message);
    }
    setPasskeyBusy(false);
  };

  const removePasskey = async (credentialId, label) => {
    const finalPasskey = passkeys.length === 1;
    const confirmation = finalPasskey
      ? `Remove the “${label}” passkey? This is your last saved passkey. It will not remove your existing password or linked Google sign-in; make sure you can access at least one of those before continuing.`
      : `Remove the “${label}” passkey from this account?`;
    if (!window.confirm(confirmation)) return;
    setPasskeyBusy(true);
    setPasskeyError('');
    setPasskeyMessage('');
    try {
      await api.deletePasskey(credentialId);
      setPasskeyMessage('Passkey removed.');
      await refreshPasskeys();
    } catch (err) {
      setPasskeyError(err.message);
    }
    setPasskeyBusy(false);
  };

  const pickPhoto = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    setPhotoBusy(true);
    setError('');
    try {
      const dataUrl = await fileToDataUrl(file);
      await api.uploadPhoto(dataUrl);
      await onUpdate();
    } catch (err) {
      setError(err.message);
    }
    setPhotoBusy(false);
  };

  const removePhoto = async (url) => {
    if (!window.confirm('Remove this photo?')) return;
    setPhotoBusy(true);
    try {
      await api.deletePhoto(url);
      await onUpdate();
    } catch (err) {
      setError(err.message);
    }
    setPhotoBusy(false);
  };

  const uploadPrivatePhoto = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    setPrivatePhotoBusy(true);
    setPrivatePhotoError('');
    try {
      const dataUrl = await fileToDataUrl(file);
      const result = await api.uploadPrivatePhoto(dataUrl);
      setPrivatePhotos(result.private_photos || []);
    } catch (err) {
      setPrivatePhotoError(err.message);
    }
    setPrivatePhotoBusy(false);
  };

  const removePrivatePhoto = async (photo) => {
    if (!window.confirm('Remove this private photo? Matches will no longer be able to open it.')) return;
    setPrivatePhotoBusy(true);
    setPrivatePhotoError('');
    try {
      const result = await api.deletePrivatePhoto(photo.id);
      setPrivatePhotos(result.private_photos || []);
    } catch (err) {
      setPrivatePhotoError(err.message);
    }
    setPrivatePhotoBusy(false);
  };

  const makeMain = async (url) => {
    const rest = (me.photos || []).filter((u) => u !== url);
    setPhotoBusy(true);
    try {
      await api.reorderPhotos([url, ...rest]);
      await onUpdate();
    } catch (err) {
      setError(err.message);
    }
    setPhotoBusy(false);
  };

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const useMyLocation = () => {
    if (!navigator.geolocation) return alert('Geolocation is not supported on this device');
    setLocating(true);
    setGeoStatus('');
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = pos.coords.latitude.toFixed(5);
        const lng = pos.coords.longitude.toFixed(5);
        let city = 'Current location';
        try {
          const place = await api.reverseGeocode(lat, lng);
          if (place && place.label) city = place.label;
        } catch { /* coordinates are still usable */ }
        setForm((f) => ({ ...f, lat, lng, city }));
        setGeoStatus(`Location set to ${city}. Save your profile to keep it.`);
        setLocating(false);
      },
      (err) => {
        setLocating(false);
        alert(err && err.code === 1
          ? 'Location permission was denied. Allow location access in your browser settings and try again.'
          : 'Could not get your location. Check that location services are on and try again.');
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
    );
  };

  const save = async () => {
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      await api.updateMe({
        name: form.name,
        age: form.age ? parseInt(form.age) : null,
        gender: form.gender,
        bio: form.bio,
        interests: form.interests.split(',').map((s) => s.trim()).filter(Boolean),
        lat: form.lat === '' ? null : parseFloat(form.lat),
        lng: form.lng === '' ? null : parseFloat(form.lng),
        city: form.city,
        show_me: form.show_me,
        is_hidden_from_discover: form.is_hidden_from_discover,
      });
      await onUpdate();
      setSaved(true);
    } catch (e) {
      setError(e.message);
    }
    setSaving(false);
  };

  return (
    <div className="profile">
      <h2 className="screen-title">Your profile</h2>
      <div className="profile-head">
        <Avatar user={me} size={84} />
        <div>
          <div className="profile-name">{me.name}, {me.age}</div>
          <div className="profile-email">{me.email}</div>
        </div>
      </div>

      <div className="gallery-section">
        <div className="gallery-head">
          <span>Photos</span>
          <span className="gallery-count">{(me.photos || []).length}/{maxPhotos}</span>
        </div>
        {!(me.photos || []).length && (
          <div className="photo-nudge">Add a profile photo to help others recognise you.</div>
        )}
        <div className="gallery-grid">
          {(me.photos || []).map((url, i) => (
            <div key={url} className="gallery-item">
              <img src={url} alt={`Photo ${i + 1}`} />
              {i === 0 && <span className="gallery-main-tag">Main</span>}
              <button className="gallery-remove" onClick={() => removePhoto(url)} aria-label="Remove photo">✕</button>
              {i !== 0 && (
                <button className="gallery-make-main" onClick={() => makeMain(url)} disabled={photoBusy}>Set main</button>
              )}
            </div>
          ))}
          {(me.photos || []).length < maxPhotos && (
            <button className="gallery-add" onClick={() => fileRef.current?.click()} disabled={photoBusy}>
              {photoBusy ? '…' : '+'}
              <span>{photoBusy ? 'Uploading' : 'Add photo'}</span>
            </button>
          )}
        </div>
      </div>
      <input ref={fileRef} type="file" accept="image/*" className="hidden-input" onChange={pickPhoto} />
      <section className="private-gallery">
        <div className="gallery-head"><span>Private photos <small>🔒</small></span><span className="gallery-count">{privatePhotos.length}/2</span></div>
        <p className="auth-note">Only your mutual matches can view these. They never appear in Discover or Search.</p>
        {privateMediaEnabled ? (
          <div className="private-gallery-grid">
            {privatePhotos.map((photo) => (
              <div className="private-gallery-item" key={photo.id}>
                <ProtectedImage src={photo.url} alt="Your private photo" />
                <button type="button" className="gallery-remove" onClick={() => removePrivatePhoto(photo)} aria-label="Remove private photo" disabled={privatePhotoBusy}>✕</button>
              </div>
            ))}
            {privatePhotos.length < 2 && (
              <button type="button" className="gallery-add" onClick={() => privatePhotoRef.current?.click()} disabled={privatePhotoBusy}>
                {privatePhotoBusy ? '…' : '+'}<span>{privatePhotoBusy ? 'Uploading' : 'Add private photo'}</span>
              </button>
            )}
          </div>
        ) : <p className="auth-note">Private image storage is not configured on the server yet.</p>}
        {privatePhotoError && <div className="error">{privatePhotoError}</div>}
      </section>
      <input ref={privatePhotoRef} type="file" accept="image/*" className="hidden-input" onChange={uploadPrivatePhoto} />
      <NotificationSettings onPreferencesChange={onNotificationPreferencesChange} />
      <ThemeSettings theme={theme} onThemeChange={onThemeChange} />
      <section className="passkey-settings">
        <div className="gallery-head"><span>Passkeys</span><span className="gallery-count">{passkeys.length}/10</span></div>
        <p className="auth-note">Sign in securely with your device’s fingerprint, face unlock, screen lock, or security key. Keep your existing password or linked Google sign-in as a backup. For security, adding or removing a passkey requires a recent sign-in (within 15 minutes).</p>
        {passkeys.map((passkey) => (
          <div className="passkey-row" key={passkey.credential_id}>
            <span><strong>{passkey.label}</strong><small>Added {passkey.created_at ? new Date(passkey.created_at).toLocaleDateString() : 'date unavailable'}{passkey.last_used_at ? ` · Last used ${new Date(passkey.last_used_at).toLocaleDateString()}` : ''}</small></span>
            <button type="button" className="btn-ghost btn-small" onClick={() => removePasskey(passkey.credential_id, passkey.label)} disabled={passkeyBusy}>Remove</button>
          </div>
        ))}
        {passkeyError && <div className="error">{passkeyError}</div>}
        {passkeyMessage && <div className="success">{passkeyMessage}</div>}
        {passkeys.length < 10 && <button type="button" className="btn-ghost btn-block" onClick={addPasskey} disabled={passkeyBusy}>{passkeyBusy ? 'Please wait…' : 'Add a passkey'}</button>}
      </section>
      <div className="form">
        <label>Name<input value={form.name} onChange={(e) => set('name', e.target.value)} /></label>
        <div className="form-row">
          <label>Age<input type="number" min="18" max="99" value={form.age} onChange={(e) => set('age', e.target.value)} /></label>
          <label>Gender
            <select value={form.gender} onChange={(e) => set('gender', e.target.value)}>
              <option value="">Prefer not to say</option>
              <option>Female</option>
              <option>Male</option>
              <option>Non-binary</option>
            </select>
          </label>
        </div>
        <label>Show me
          <select value={form.show_me} onChange={(e) => set('show_me', e.target.value)}>
            <option value="everyone">Everyone</option>
            <option value="women">Women</option>
            <option value="men">Men</option>
            <option value="nonbinary">Non-binary people</option>
          </select>
        </label>
        <label className="check-row visibility-toggle">
          <input
            type="checkbox"
            checked={form.is_hidden_from_discover}
            onChange={(e) => set('is_hidden_from_discover', e.target.checked)}
          />
          <span><strong>Hide me from Discover &amp; Search</strong><small>Existing matches and chats stay available.</small></span>
        </label>
        <label>Suburb / city
          <input
            value={form.city}
            onChange={(e) => set('city', e.target.value)}
            placeholder="e.g. Suburb or city"
            maxLength={80}
          />
        </label>
        <button type="button" className="btn-ghost btn-small" onClick={useMyLocation} disabled={locating}>
          {locating ? '📍 Finding your location…' : '📍 Use my current location'}
        </button>
        {geoStatus && <div className="geo-status">{geoStatus}</div>}
        <label>Bio<textarea value={form.bio} onChange={(e) => set('bio', e.target.value)} rows="4" placeholder="Tell people a bit about yourself…" /></label>
        <label>Interests (comma separated)<input value={form.interests} onChange={(e) => set('interests', e.target.value)} placeholder="Coffee, live music, hiking" /></label>
        {error && <div className="error">{error}</div>}
        {saved && <div className="success">Profile saved ✓</div>}
        <button className="btn-primary btn-block" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save profile'}</button>
        <div className="profile-legal">
          <button className="link-btn" onClick={() => setLegal('terms')}>Terms</button> · <button className="link-btn" onClick={() => setLegal('privacy')}>Privacy</button> · <button className="link-btn" onClick={() => setLegal('safety')}>Safety</button> · <a className="link-btn" href="/faq">FAQ</a> · <button className="link-btn" onClick={() => setSupportOpen(true)}>Contact &amp; privacy requests</button>
        </div>
        {legal && <LegalScreen kind={legal} onBack={() => setLegal(null)} />}
        {supportOpen && <SupportScreen onBack={() => setSupportOpen(false)} />}
        {isAdmin && <button className="moderation-launch" onClick={() => setAdminOpen(true)}>
          <span className="moderation-launch-icon">🛡</span><span><strong>Moderation console</strong><small>Reports, member accounts and support inbox</small></span><span className="moderation-launch-arrow">→</span>
        </button>}
        {adminOpen && <AdminPanel onClose={() => setAdminOpen(false)} />}
        <button className="btn-danger btn-block" onClick={onLogout}>Log out</button>
        <button className="btn-ghost btn-block danger-ghost" onClick={deleteAccount}>Delete my account & data</button>
      </div>
    </div>
  );
}

// ---------------- App root ----------------
export default function App() {
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem('krave-theme') === 'neon' ? 'neon' : 'classic'; } catch { return 'classic'; }
  });
  const changeTheme = (next) => {
    const value = next === 'neon' ? 'neon' : 'classic';
    setTheme(value);
    try { localStorage.setItem('krave-theme', value); } catch { /* storage may be unavailable */ }
  };
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  const publicLegalKind = window.location.pathname === '/privacy' ? 'privacy' : window.location.pathname === '/terms' ? 'terms' : null;
  const publicAnnouncement = window.location.pathname === '/announcement/launch';
  const publicFAQ = window.location.pathname === '/faq';
  const [me, setMe] = useState(null);
  const [booting, setBooting] = useState(!publicLegalKind && !publicAnnouncement && !publicFAQ);
  const [tab, setTab] = useState(() => {
    const requested = new URLSearchParams(window.location.search).get('tab');
    if (['discover', 'nearby', 'search', 'likes', 'matches', 'rooms', 'profile', 'live'].includes(requested)) return requested;
    if (window.location.pathname === '/live') return 'live';
    return window.location.pathname === '/discover/nearby' ? 'nearby' : 'discover';
  });
  const navigate = (next) => {
    if (liveHostActive && next !== 'live') return;
    setTab(next);
    const path = next === 'nearby' ? '/discover/nearby' : next === 'live' ? '/live' : '/';
    const url = next === 'rooms' ? '/?tab=rooms' : path;
    if (`${window.location.pathname}${window.location.search}` !== url) window.history.pushState(null, '', url);
  };
  const [liveHostActive, setLiveHostActive] = useState(false);
  const [chatWith, setChatWith] = useState(null);
  const [matches, setMatches] = useState([]);
  const [socket, setSocket] = useState(null);
  const [matchCelebration, setMatchCelebration] = useState(null);
  const [toast, setToast] = useState(null);
  const [notificationPrefs, setNotificationPrefs] = useState({ inApp: true, email: false });
  const notificationPrefsRef = useRef(notificationPrefs);
  notificationPrefsRef.current = notificationPrefs;
  const [sheetUser, setSheetUser] = useState(null);
  const [sheetBusy, setSheetBusy] = useState(false);
  const socketRef = useRef(null);
  const toastTimerRef = useRef(null);
  const lastToastRef = useRef({ type: '', at: 0 });
  const chatWithRef = useRef(chatWith);
  chatWithRef.current = chatWith;
  const showToast = useCallback((item) => {
    if (!notificationPrefsRef.current.inApp) return;
    const now = Date.now();
    if (item?.type && lastToastRef.current.type === item.type && now - lastToastRef.current.at < 3000) return;
    lastToastRef.current = { type: item?.type || '', at: now };
    setToast(item);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 6500);
  }, []);

  useEffect(() => {
    const onPopState = () => {
      if (liveHostActive) {
        if (window.location.pathname !== '/live') window.history.replaceState(null, '', '/live');
        setTab('live');
        return;
      }
      const requested = new URLSearchParams(window.location.search).get('tab');
      if (['discover', 'nearby', 'search', 'likes', 'matches', 'rooms', 'profile', 'live'].includes(requested)) setTab(requested);
      else if (window.location.pathname === '/live') setTab('live');
      else setTab(window.location.pathname === '/discover/nearby' ? 'nearby' : 'discover');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [liveHostActive]);

  const loadMatches = useCallback(async () => {
    try { setMatches(await api.matches()); } catch { /* ignore */ }
  }, []);

  const refreshMe = useCallback(async () => {
    const m = await api.me();
    setMe(m);
  }, []);
  const updateMeQuota = useCallback((quota) => {
    setMe((current) => current ? { ...current, ...quota } : current);
  }, []);

  useEffect(() => {
    if (publicLegalKind || publicAnnouncement || publicFAQ) return undefined;
    // The session cookie may still be valid after a reload even though the
    // in-memory token is gone, so always ask the server who we are.
    api.me()
      .then((m) => { setMe(m); loadMatches(); })
      .catch(() => setToken(null))
      .finally(() => setBooting(false));
    return undefined;
  }, [loadMatches, publicLegalKind, publicAnnouncement, publicFAQ]);

  useEffect(() => {
    if (!me) {
      setNotificationPrefs({ inApp: true, email: false });
      return undefined;
    }
    let cancelled = false;
    api.notificationPreferences().then((prefs) => {
      if (!cancelled) setNotificationPrefs({ inApp: prefs.inApp, email: prefs.email });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [me?.id]);

  useEffect(() => {
    if (!me) return;
    let cancelled = false;
    (async () => {
      const useQueryToken = await getPreviewAuthFallback();
      if (cancelled || socketRef.current) return;
      const tk = getToken();
      const s = io({
        auth: { token: tk },
        ...(useQueryToken ? { query: { token: tk } } : {}),
      });
      socketRef.current = s;
      setSocket(s);
      s.on('message:new', (message) => {
        loadMatches();
        const senderId = Number(message?.sender_id);
        if (senderId && senderId !== Number(me.id) && Number(message?.conversationWith) !== Number(chatWithRef.current)) {
          showToast({ type: 'message', title: 'New message', body: 'You have a new message on KRAVE.' });
        }
      });
      s.on('message:deleted', loadMatches);
      s.on('conversation:cleared', loadMatches);
      s.on('match:new', (user) => {
        setMatchCelebration(user);
        loadMatches();
        refreshMe();
      });
      s.on('likes:changed', () => refreshMe());
      s.on('matches:changed', () => loadMatches());
      s.on('admin:report:new', (notification) => showToast(notification));
    })();
    return () => { cancelled = true; };
  }, [me, loadMatches, refreshMe, showToast]);

  useEffect(() => {
    const onServiceWorkerMessage = (event) => {
      if (event.data?.type === 'push-notification' && event.data.notification) showToast(event.data.notification);
    };
    navigator.serviceWorker?.addEventListener('message', onServiceWorkerMessage);
    return () => navigator.serviceWorker?.removeEventListener('message', onServiceWorkerMessage);
  }, [showToast]);

  const handleAuth = async (token) => {
    setToken(token);
    await refreshMe();
    loadMatches();
  };

  const logout = () => {
    api.logout().catch(() => {});
    setToken(null);
    setMe(null);
    setChatWith(null);
    setMatches([]);
    if (socketRef.current) {
      socketRef.current.disconnect();
      socketRef.current = null;
      setSocket(null);
    }
  };

  const sheetSwipe = async (type) => {
    if (!sheetUser) return;
    setSheetBusy(true);
    try {
      const res = await api.swipe(sheetUser.id, type);
      setSheetUser(null);
      refreshMe();
      loadMatches();
      if (res.matched && res.match) setMatchCelebration(res.match);
    } catch (e) {
      alert(e.message);
    }
    setSheetBusy(false);
  };

  const openChat = (userId) => setChatWith(userId);
  const deleteConversation = async (userId, name = 'this person') => {
    if (!window.confirm(`Delete your conversation with ${name} from your inbox? They will keep their copy.`)) return;
    try {
      await api.clearConversation(userId);
      setMatches((current) => current.filter((match) => Number(match.id) !== Number(userId)));
      if (Number(chatWithRef.current) === Number(userId)) setChatWith(null);
    } catch (error) {
      alert(error.message || 'Could not delete this conversation.');
    }
  };
  const openProfile = (user, source = 'search') => setSheetUser({ ...user, _source: source });
  const closeChat = () => { setChatWith(null); loadMatches(); };

  if (publicAnnouncement) return <LaunchAnnouncement />;
  if (publicLegalKind) return <LegalScreen kind={publicLegalKind} publicPage />;
  if (publicFAQ) return <FAQPage />;
  if (booting) return <div className="boot">Loading KRAVE…</div>;
  if (!me) return <AuthScreen onAuth={handleAuth} />;
  if (window.location.pathname === '/support') {
    return <SupportScreen onBack={() => { window.history.replaceState(null, '', '/'); setTab('profile'); }} />;
  }

  const unreadTotal = matches.reduce((n, m) => n + (m.unread || 0), 0);

  return (
    <div className="app-shell">
      <div className="app-column">
        {toast && (
          <div className="krave-toast" role="status" aria-live="polite">
            <div><strong>{toast.title || 'KRAVE'}</strong><span>{toast.body || 'You have a new notification.'}</span></div>
            <button type="button" onClick={() => { const destination = toast.type === 'admin-report' ? 'profile' : 'matches'; setToast(null); navigate(destination); }}>
              {toast.type === 'admin-report' ? 'Review' : 'Open'}
            </button>
            <button type="button" className="krave-toast-dismiss" aria-label="Dismiss notification" onClick={() => setToast(null)}>×</button>
          </div>
        )}
        {sheetUser && (
          <ProfileSheet
            user={sheetUser}
            onClose={() => setSheetUser(null)}
            onLike={() => sheetSwipe('like')}
            onPass={() => sheetSwipe('pass')}
            onMessage={() => { setSheetUser(null); openChat(sheetUser.id); }}
            busy={sheetBusy}
            unmatchedMessagesRemaining={me.unmatched_messages_remaining ?? 3}
          />
        )}
        {matchCelebration && (
          <MatchCelebration
            me={me}
            user={matchCelebration}
            onClose={() => setMatchCelebration(null)}
            onMessage={() => { const id = matchCelebration.id; setMatchCelebration(null); openChat(id); }}
            onViewProfile={() => { openProfile(matchCelebration, 'match'); setMatchCelebration(null); }}
          />
        )}
        {chatWith ? (
          <ChatScreen userId={chatWith} socket={socket} me={me} onBack={closeChat} onQuotaChange={updateMeQuota} onOpenProfile={openProfile} onDeleteConversation={deleteConversation} />
        ) : (
          <>
            <header className="app-header">
              <div className="logo">KRAVE<span className="logo-dot">.</span></div>
              {me.incoming_likes > 0 && (
                <button className="likes-pill" onClick={() => navigate('likes')}>✧ {me.incoming_likes} new likes</button>
              )}
            </header>
            <main className="app-main">
              {tab === 'discover' && <DiscoverScreen me={me} onOpenProfile={openProfile} onMatch={setMatchCelebration} />}
              {tab === 'live' && <React.Suspense fallback={<div className="live-loading">Opening KRAVE Live…</div>}><LiveScreen onLiveStatusChange={setLiveHostActive} /></React.Suspense>}
              {tab === 'search' && <SearchScreen me={me} onOpenProfile={openProfile} />}
              {tab === 'nearby' && <NearbyScreen me={me} onOpenProfile={openProfile} onGoProfile={() => navigate('profile')} />}
              {tab === 'likes' && <LikesScreen incomingLikes={me.incoming_likes} onGoDiscover={() => navigate('discover')} />}
              {tab === 'matches' && <MatchesScreen matches={matches} onOpenChat={openChat} onOpenProfile={openProfile} onDeleteConversation={deleteConversation} isAdmin={me.is_admin} />}
              {tab === 'rooms' && <ChatRoomsScreen socket={socket} me={me} />}
              {tab === 'profile' && <ProfileScreen me={me} onUpdate={refreshMe} onLogout={logout} onNotificationPreferencesChange={setNotificationPrefs} theme={theme} onThemeChange={changeTheme} />}
            </main>
            {!liveHostActive && <nav className="tabbar" aria-label="Main navigation">
              <button className={tab === 'discover' ? 'active' : ''} onClick={() => navigate('discover')} aria-current={tab === 'discover' ? 'page' : undefined}><span className="tabbar-icon" aria-hidden="true">🧭</span><span className="tabbar-label">Discover</span></button>
              <button className={tab === 'live' ? 'active' : ''} onClick={() => navigate('live')} aria-current={tab === 'live' ? 'page' : undefined}><span className="tabbar-icon" aria-hidden="true">🔴</span><span className="tabbar-label">Live</span></button>
              <button className={tab === 'nearby' ? 'active' : ''} onClick={() => navigate('nearby')} aria-current={tab === 'nearby' ? 'page' : undefined}><span className="tabbar-icon" aria-hidden="true">⌖</span><span className="tabbar-label">Nearby</span></button>
              <button className={tab === 'search' ? 'active' : ''} onClick={() => navigate('search')} aria-current={tab === 'search' ? 'page' : undefined}><span className="tabbar-icon" aria-hidden="true">🔍</span><span className="tabbar-label">Search</span></button>
              <button className={tab === 'likes' ? 'active' : ''} onClick={() => navigate('likes')} aria-current={tab === 'likes' ? 'page' : undefined}><span className="tabbar-icon" aria-hidden="true">✧</span><span className="tabbar-label">Likes{me.incoming_likes > 0 && <em className="badge">{me.incoming_likes}</em>}</span></button>
              <button className={tab === 'matches' ? 'active' : ''} onClick={() => navigate('matches')} aria-current={tab === 'matches' ? 'page' : undefined}><span className="tabbar-icon" aria-hidden="true">◌</span><span className="tabbar-label">Chats{unreadTotal > 0 && <em className="badge">{unreadTotal}</em>}</span></button>
              <button className={tab === 'rooms' ? 'active' : ''} onClick={() => navigate('rooms')} aria-current={tab === 'rooms' ? 'page' : undefined}><span className="tabbar-icon" aria-hidden="true">#</span><span className="tabbar-label">Rooms</span></button>
              <button className={tab === 'profile' ? 'active' : ''} onClick={() => navigate('profile')} aria-current={tab === 'profile' ? 'page' : undefined}><span className="tabbar-icon" aria-hidden="true">○</span><span className="tabbar-label">Profile</span></button>
            </nav>}
          </>
        )}
      </div>
    </div>
  );
}
