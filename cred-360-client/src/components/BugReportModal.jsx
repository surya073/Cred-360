import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import api from '../services/api';
import {
  RiBugLine, RiUploadCloud2Line, RiScreenshot2Line, RiDeleteBinLine,
  RiCheckboxCircleLine, RiArrowDownSLine, RiErrorWarningLine, RiShieldKeyholeLine, RiLoader4Line,
} from 'react-icons/ri';
import '../styles/bug-reports.css';
import CloseButton from './CloseButton';

const API = '/server/cred_360_function';

export const BUG_CATEGORIES = [
  { value: 'ui',           label: 'UI / UX' },
  { value: 'functional',   label: 'Functional issue' },
  { value: 'performance',  label: 'Performance' },
  { value: 'login',        label: 'Login / access' },
  { value: 'security',     label: 'Credential security' },
  { value: 'chat',         label: 'Team chat' },
  { value: 'notification', label: 'Notifications' },
  { value: 'other',        label: 'Other' },
];

export const BUG_SEVERITIES = [
  { value: 'low',      label: 'Low' },
  { value: 'medium',   label: 'Medium' },
  { value: 'high',     label: 'High' },
  { value: 'critical', label: 'Critical' },
];

export const BUG_STATUSES = [
  { value: 'open',        label: 'Open' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'resolved',    label: 'Resolved' },
  { value: 'closed',      label: 'Closed' },
  { value: 'wont_fix',    label: "Won't fix" },
];

export const labelOf = (list, value) => list.find((x) => x.value === value)?.label || value || '—';

const TITLE_MAX = 150;
const DESC_MAX = 5000;
const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

const fmtBytes = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

const collectBrowserInfo = () => {
  const nav = window.navigator || {};
  let tz = '';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { /* ignore */ }
  return [
    `UA: ${nav.userAgent || 'unknown'}`,
    `Viewport: ${window.innerWidth}x${window.innerHeight} @${window.devicePixelRatio || 1}x`,
    `Screen: ${window.screen?.width || '?'}x${window.screen?.height || '?'}`,
    `Language: ${nav.language || 'unknown'}`,
    tz && `Time zone: ${tz}`,
  ].filter(Boolean).join('\n');
};

const canCaptureScreen = () =>
  typeof navigator !== 'undefined' && !!navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function';

const canvasToBlob = (canvas, type, quality) =>
  new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, quality));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Grab one frame of a getDisplayMedia stream; always stops every track.
async function captureScreenFrame() {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  try {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await new Promise((resolve, reject) => {
      video.onloadedmetadata = resolve;
      video.onerror = () => reject(new Error('Could not read the captured screen.'));
    });
    await video.play();
    await wait(250); // let the first real frame (and our hidden dialog) settle

    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h) throw new Error('The captured screen was empty.');

    // PNG first; fall back to smaller encodings / sizes to stay under the upload limit.
    const attempts = [[1, 'image/png'], [1, 'image/jpeg', 0.85], [0.75, 'image/jpeg', 0.8], [0.5, 'image/jpeg', 0.8]];
    for (const [scale, type, quality] of attempts) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await canvasToBlob(canvas, type, quality);
      if (blob && blob.size <= MAX_BYTES) return blob;
    }
    throw new Error('The capture is too large. Try capturing a single window instead.');
  } finally {
    stream.getTracks().forEach((t) => t.stop());
  }
}

const errorFromResponse = (err) => {
  const status = err?.response?.status;
  const msg = err?.response?.data?.error || err?.response?.data?.message;
  if (status === 413) return msg || 'The screenshot is too large. Use an image under 5 MB.';
  if (status === 429) return msg || 'You have sent several reports recently. Please wait a few minutes and try again.';
  if (msg) return msg;
  if (!err?.response) return 'Network error. Check your connection and try again.';
  return 'Could not send the report. Please try again.';
};

const emptyForm = () => ({ title: '', description: '', category: 'functional', severity: 'medium' });

/**
 * "Report a bug" dialog.
 * Props: open, onClose(), onSubmitted(report), onViewReports() (optional; defaults to navigating to #/bugs).
 */
export default function BugReportModal({ open, onClose, onSubmitted, onViewReports }) {
  const [form, setForm]         = useState(emptyForm);
  const [errors, setErrors]     = useState({});
  const [shot, setShot]         = useState(null); // { blob, name }
  const [preview, setPreview]   = useState(null);
  const [shotError, setShotError] = useState('');
  const [capturing, setCapturing] = useState(false);
  const [sending, setSending]   = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [result, setResult]     = useState(null);
  const [showTech, setShowTech] = useState(false);
  const [tech, setTech]         = useState({ page_url: '', browser_info: '' });

  const titleRef = useRef(null);
  const fileRef  = useRef(null);
  const sendingRef = useRef(false);

  // Reset + snapshot technical details every time the dialog opens.
  useEffect(() => {
    if (!open) return;
    setForm(emptyForm());
    setErrors({});
    setShot(null);
    setShotError('');
    setSubmitError('');
    setResult(null);
    setShowTech(false);
    setTech({ page_url: window.location.href, browser_info: collectBrowserInfo() });
    const id = requestAnimationFrame(() => titleRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [open]);

  // Lock background scroll while open.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, [open]);

  // Object URL for the screenshot preview.
  useEffect(() => {
    if (!shot) { setPreview(null); return; }
    const url = URL.createObjectURL(shot.blob);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [shot]);

  const requestClose = useCallback(() => {
    if (sendingRef.current || capturing) return;
    onClose?.();
  }, [onClose, capturing]);

  if (!open) return null;

  const set = (key) => (e) => {
    const value = e.target.value;
    setForm((f) => ({ ...f, [key]: value }));
    if (errors[key]) setErrors((x) => ({ ...x, [key]: undefined }));
  };

  const onPickFile = (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!ALLOWED_TYPES.includes(file.type)) {
      setShotError('Only PNG, JPEG or WebP images can be attached.');
      return;
    }
    if (file.size > MAX_BYTES) {
      setShotError(`That image is ${fmtBytes(file.size)}. The limit is 5 MB.`);
      return;
    }
    setShotError('');
    setShot({ blob: file, name: file.name });
  };

  const onCapture = async () => {
    setShotError('');
    setCapturing(true);
    try {
      const blob = await captureScreenFrame();
      setShot({ blob, name: blob.type === 'image/png' ? 'screenshot.png' : 'screenshot.jpg' });
    } catch (err) {
      if (err?.name === 'NotAllowedError' || err?.name === 'AbortError') setShotError('Screen capture was cancelled.');
      else setShotError(err?.message || 'Screen capture failed. Try uploading an image instead.');
    } finally {
      setCapturing(false);
    }
  };

  const validate = () => {
    const e = {};
    const title = form.title.trim();
    const desc = form.description.trim();
    if (!title) e.title = 'Give the bug a short title.';
    else if (title.length > TITLE_MAX) e.title = `Keep the title under ${TITLE_MAX} characters.`;
    if (!desc) e.description = 'Describe what happened and what you expected.';
    else if (desc.length > DESC_MAX) e.description = `Keep the description under ${DESC_MAX} characters.`;
    return e;
  };

  const onSubmit = async (ev) => {
    ev.preventDefault();
    if (sendingRef.current) return;
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length) {
      (e.title ? titleRef.current : document.getElementById('br-f-desc'))?.focus();
      return;
    }
    sendingRef.current = true;
    setSending(true);
    setSubmitError('');
    try {
      const fd = new FormData();
      fd.append('title', form.title.trim());
      fd.append('description', form.description.trim());
      fd.append('category', form.category);
      fd.append('severity', form.severity);
      fd.append('page_url', tech.page_url);
      fd.append('browser_info', tech.browser_info);
      if (shot) fd.append('screenshot', shot.blob, shot.name);
      const res = await api.post(`${API}/api/bug-reports`, fd);
      if (res.data?.success === false) throw Object.assign(new Error(res.data.error), { response: res });
      const report = res.data?.data || null;
      setResult(report || {});
      onSubmitted?.(report);
    } catch (err) {
      setSubmitError(errorFromResponse(err));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const viewReports = () => {
    if (onViewReports) onViewReports();
    else window.location.hash = '#/bugs';
    onClose?.();
  };

  const descLen = form.description.length;

  return createPortal(
    <div className={`modal-overlay br-overlay${capturing ? ' br-capture-hide' : ''}`} onClick={requestClose}>
      <div
        className="modal br-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="br-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 className="modal-title br-modal-title" id="br-modal-title">
            <span className="br-title-icon" aria-hidden="true"><RiBugLine size={16} /></span>
            Report a bug
          </h2>
          <CloseButton className="br-close" onClick={requestClose} disabled={sending} />
        </div>

        {result ? (
          <>
            <div className="modal-body br-success" role="status" aria-live="polite">
              <span className="br-success-icon" aria-hidden="true"><RiCheckboxCircleLine size={40} /></span>
              <h3 className="br-success-title">Thanks, your report was sent</h3>
              {result.bug_reference && (
                <p className="br-success-ref">
                  Reference <code className="br-mono">{result.bug_reference}</code>
                </p>
              )}
              <p className="br-muted">We'll update its status as it is reviewed. You can follow it under My reports.</p>
            </div>
            <div className="modal-footer br-footer">
              <button type="button" className="btn btn-secondary" onClick={onClose}>Close</button>
              <button type="button" className="btn btn-primary" onClick={viewReports}>View my reports</button>
            </div>
          </>
        ) : (
          <form className="br-form" onSubmit={onSubmit} noValidate>
            <div className="modal-body br-body">
              {submitError && (
                <div className="br-alert" role="alert">
                  <RiErrorWarningLine size={16} aria-hidden="true" />
                  <span>{submitError}</span>
                </div>
              )}

              <div className="br-field">
                <label className="form-label" htmlFor="br-f-title">Title <span className="br-req" aria-hidden="true">*</span></label>
                <input
                  id="br-f-title"
                  ref={titleRef}
                  className={`form-input br-input${errors.title ? ' br-invalid' : ''}`}
                  value={form.title}
                  onChange={set('title')}
                  maxLength={TITLE_MAX}
                  placeholder="e.g. Share link button does nothing"
                  aria-invalid={!!errors.title}
                  aria-describedby={errors.title ? 'br-f-title-err' : undefined}
                  required
                />
                {errors.title && <p className="br-err" id="br-f-title-err">{errors.title}</p>}
              </div>

              <div className="br-field">
                <div className="br-label-row">
                  <label className="form-label" htmlFor="br-f-desc">Description <span className="br-req" aria-hidden="true">*</span></label>
                  <span className={`br-counter${descLen > DESC_MAX * 0.9 ? ' br-counter-warn' : ''}`} aria-live="polite">
                    {descLen}/{DESC_MAX}
                  </span>
                </div>
                <textarea
                  id="br-f-desc"
                  className={`form-input br-textarea${errors.description ? ' br-invalid' : ''}`}
                  value={form.description}
                  onChange={set('description')}
                  maxLength={DESC_MAX}
                  rows={5}
                  placeholder={'What happened? What did you expect?\nSteps to reproduce help a lot.'}
                  aria-invalid={!!errors.description}
                  aria-describedby={errors.description ? 'br-f-desc-err' : undefined}
                  required
                />
                {errors.description && <p className="br-err" id="br-f-desc-err">{errors.description}</p>}
              </div>

              <div className="br-grid-2">
                <div className="br-field">
                  <label className="form-label" htmlFor="br-f-cat">Category</label>
                  <select id="br-f-cat" className="form-input br-input" value={form.category} onChange={set('category')}>
                    {BUG_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                  </select>
                </div>

                <fieldset className="br-field br-fieldset">
                  <legend className="form-label">Severity</legend>
                  <div className="br-seg" role="radiogroup" aria-label="Severity">
                    {BUG_SEVERITIES.map((s) => (
                      <label key={s.value} className={`br-seg-item br-sev-${s.value}${form.severity === s.value ? ' is-active' : ''}`}>
                        <input
                          type="radio"
                          name="br-severity"
                          value={s.value}
                          checked={form.severity === s.value}
                          onChange={set('severity')}
                        />
                        <span>{s.label}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              </div>

              <div className="br-field">
                <span className="form-label">Screenshot <span className="br-optional">(optional)</span></span>
                <p className="br-hint">
                  <RiShieldKeyholeLine size={14} aria-hidden="true" />
                  Screenshots may show passwords or other secrets on screen. Hide them before capturing or uploading.
                </p>

                {preview ? (
                  <div className="br-shot">
                    <img src={preview} alt="Screenshot preview" className="br-shot-img" />
                    <div className="br-shot-meta">
                      <span className="br-shot-name" title={shot.name}>{shot.name}</span>
                      <span className="br-muted">{fmtBytes(shot.blob.size)}</span>
                      <button type="button" className="btn btn-secondary br-btn-sm" onClick={() => setShot(null)} disabled={sending}>
                        <RiDeleteBinLine size={15} /> Remove
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="br-shot-actions">
                    <button type="button" className="btn btn-secondary br-btn-sm" onClick={() => fileRef.current?.click()} disabled={sending || capturing}>
                      <RiUploadCloud2Line size={16} /> Upload
                    </button>
                    {canCaptureScreen() && (
                      <button type="button" className="btn btn-secondary br-btn-sm" onClick={onCapture} disabled={sending || capturing}>
                        {capturing ? <RiLoader4Line size={16} className="br-spin" /> : <RiScreenshot2Line size={16} />}
                        {capturing ? 'Capturing…' : 'Capture screen'}
                      </button>
                    )}
                    <input
                      ref={fileRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="br-file"
                      onChange={onPickFile}
                      tabIndex={-1}
                      aria-hidden="true"
                    />
                  </div>
                )}
                {shotError && <p className="br-err" role="alert">{shotError}</p>}
                {!preview && <p className="br-muted br-small">PNG, JPEG or WebP, up to 5 MB.</p>}
              </div>

              <div className="br-tech">
                <button
                  type="button"
                  className="br-tech-toggle"
                  onClick={() => setShowTech((v) => !v)}
                  aria-expanded={showTech}
                  aria-controls="br-tech-panel"
                >
                  <RiArrowDownSLine size={18} className={`br-chevron${showTech ? ' is-open' : ''}`} aria-hidden="true" />
                  Technical details <span className="br-muted">(sent automatically)</span>
                </button>
                {showTech && (
                  <dl className="br-tech-panel" id="br-tech-panel">
                    <dt>Page</dt>
                    <dd className="br-mono">{tech.page_url}</dd>
                    <dt>Browser</dt>
                    <dd className="br-mono br-pre">{tech.browser_info}</dd>
                  </dl>
                )}
              </div>
            </div>

            <div className="modal-footer br-footer">
              <button type="button" className="btn btn-secondary" onClick={requestClose} disabled={sending}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={sending || capturing} aria-busy={sending}>
                {sending ? <><RiLoader4Line size={16} className="br-spin" /> Sending…</> : 'Send report'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body
  );
}
