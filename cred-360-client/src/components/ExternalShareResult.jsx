import React, { useState } from 'react';
import { RiCheckLine, RiFileCopyLine, RiErrorWarningLine, RiShieldKeyholeLine, RiMailLine, RiMailCloseLine } from 'react-icons/ri';
import { copyText } from '../utils/secrets';
import CloseButton from './CloseButton';

// Shown once after an external share. Each recipient's e-mail carries only the link; the
// passphrase is shown HERE, once, for the sharer to send through another channel (call, SMS,
// chat). Two channels mean a forwarded or intercepted e-mail alone opens nothing.
//
// results: [{ email, ok, passphrase, email_sent, replaced, expiry, error }]
export default function ExternalShareResult({ results = [], kind = 'password', onClose }) {
  const [copied, setCopied] = useState('');
  const ok = results.filter(r => r.ok);
  const failed = results.filter(r => !r.ok);

  const copy = async (key, text) => {
    try { await copyText(text); setCopied(key); setTimeout(() => setCopied(''), 1500); } catch (e) { /* clipboard blocked */ }
  };
  const copyAll = () => copy('all', ok.map(r => `${r.email}: ${r.passphrase}`).join('\n'));

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal modal-sm ext-result" role="dialog" aria-modal="true" aria-labelledby="ext-result-title" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title" id="ext-result-title">
            {ok.length ? `${kind === 'folder' ? 'Folder' : 'Password'} shared externally` : 'External share failed'}
          </h2>
          <CloseButton onClick={onClose} />
        </div>
        <div className="modal-body">
          {ok.length > 0 && (
            <div className="ext-result-callout">
              <RiShieldKeyholeLine size={18} />
              <div>
                <strong>Send each passphrase separately.</strong> The e-mail contains only the secure link.
                Share the passphrase by phone, SMS or chat. It is not stored in readable form and
                <strong> will not be shown again</strong>.
              </div>
            </div>
          )}

          <ul className="ext-result-list">
            {ok.map((r) => (
              <li key={r.email} className="ext-result-row">
                <div className="ext-result-who">
                  <span className="ext-result-email">{r.email}</span>
                  <span className={`ext-result-mail ${r.email_sent ? 'is-ok' : 'is-warn'}`}>
                    {r.email_sent ? <><RiMailLine size={12} /> Link e-mailed</> : <><RiMailCloseLine size={12} /> E-mail not sent: copy the link</>}
                    {r.replaced ? ' · previous link replaced' : ''}
                  </span>
                </div>
                <div className="ext-result-pass">
                  <code>{r.passphrase}</code>
                  <button type="button" className="icon-btn" onClick={() => copy(r.email, r.passphrase)} aria-label={`Copy passphrase for ${r.email}`}>
                    {copied === r.email ? <RiCheckLine size={14} /> : <RiFileCopyLine size={14} />}
                  </button>
                </div>
                {!r.email_sent && r.link && (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => copy(`l-${r.email}`, r.link)}>
                    {copied === `l-${r.email}` ? 'Link copied' : 'Copy link'}
                  </button>
                )}
              </li>
            ))}
            {failed.map((r) => (
              <li key={r.email} className="ext-result-row is-failed">
                <div className="ext-result-who">
                  <span className="ext-result-email">{r.email}</span>
                  <span className="ext-result-mail is-err"><RiErrorWarningLine size={12} /> {r.error || 'Could not share'}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <div className="modal-footer">
          {ok.length > 1 && <button className="btn btn-secondary" onClick={copyAll}>{copied === 'all' ? 'Copied' : 'Copy all'}</button>}
          <button className="btn btn-primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}
