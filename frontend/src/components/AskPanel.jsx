import { useRef, useState } from 'react';
import { api, errorText } from '../api.js';
import ClaimAssistant from './ClaimAssistant.jsx';
import Icon from './Icon.jsx';

const FRIENDLY = {
  ai_not_configured: 'The assistant is not configured yet. An admin needs to add the Azure AI Foundry settings.',
  ai_unavailable: 'The assistant is temporarily unavailable. Please try again in a minute.',
  rate_limited: 'You are asking very quickly. Please wait a moment and try again.',
  unsafe_question: 'Please rephrase your question about your insurance cover.',
  content_filtered: 'That question was blocked by the content filter. Please rephrase it.',
  policy_not_found: 'We could not find that policy on your account.',
};

// Renders "text [1][2]" with the markers as small citation chips.
function AnswerText({ text }) {
  const parts = text.split(/(\[(?:\d{1,2}|P)\])/g);
  return <p className="ask-answer">{parts.map((p, i) => (/^\[(\d{1,2}|P)\]$/.test(p) ? <sup key={i} className="cite">{p.slice(1, -1)}</sup> : p))}</p>;
}

function Turn({ turn, onStartClaim, policyId, onClaimFiled }) {
  const [rated, setRated] = useState(null);
  const rate = async (helpful) => {
    setRated(helpful);
    try { await api('/rag/feedback', { method: 'POST', body: { ask_id: turn.a.id, helpful } }); } catch { /* best effort */ }
  };
  if (turn.a.action === 'start_claim') {
    return (
      <div className="ask-turn">
        <div className="ask-q"><Icon name="user" size={15} />{turn.q}</div>
        <div className="ask-a claim-flow">
          <p className="ask-answer">{turn.a.answer}</p>
          <ClaimAssistant policyId={policyId} onDone={onClaimFiled} />
        </div>
      </div>
    );
  }
  return (
    <div className="ask-turn">
      <div className="ask-q"><Icon name="user" size={15} />{turn.q}</div>
      <div className={`ask-a ${turn.a.grounded ? '' : 'ungrounded'}`}>
        <AnswerText text={turn.a.answer} />
        {turn.a.citations.length > 0 && (
          <ol className="ask-sources">
            {turn.a.citations.map((c) => (
              <li key={c.ref} value={c.ref === 'P' ? undefined : Number(c.ref)}>
                <b>{c.ref === 'P' ? 'P' : c.ref}</b> {c.title}{c.section ? <span className="muted"> · {c.section}</span> : null}
              </li>
            ))}
          </ol>
        )}
        {turn.a.action === 'offer_claim' && (
          <button type="button" className="btn small" style={{ marginTop: '.7rem' }} onClick={onStartClaim}><Icon name="claim" size={16} />Start a claim with the assistant</button>
        )}
        <div className="ask-foot">
          <span className="small muted">{turn.a.grounded ? 'Answer based only on the policy documents shown.' : 'No matching clause found.'}</span>
          {rated === null
            ? <span className="ask-rate"><button type="button" onClick={() => rate(true)} aria-label="Helpful"><Icon name="check" size={15} />Helpful</button><button type="button" onClick={() => rate(false)} aria-label="Not helpful"><Icon name="close" size={15} />Not helpful</button></span>
            : <span className="small muted">Thanks for the feedback</span>}
        </div>
      </div>
    </div>
  );
}

/**
 * Ask questions answered from policy wordings (rag-service via the gateway).
 * context: { category?, plan_id?, policy_id? }  plans: optional [{id, label}] to narrow to one plan.
 */
const CLAIM_INTRO = "I can help you file a claim. I'll ask for a few details, then for each document your claim needs. "
  + "I'll check every document as you upload it and tell you whether the claim looks eligible before you send it to our claims team.";
const claimTurn = () => ({ q: 'I want to file a claim', a: { id: `claim-${Date.now()}`, answer: CLAIM_INTRO, action: 'start_claim', citations: [], grounded: false } });

/**
 * startClaim: open the guided claim flow straight away (e.g. from a policy's "File claim" button).
 * onClaimFiled(claim): called after the customer submits a claim from the flow.
 */
export default function AskPanel({ title = 'Ask about your cover', subtitle, context = {}, suggestions = [], plans, startClaim = false, onClaimFiled }) {
  const [question, setQuestion] = useState('');
  const [planId, setPlanId] = useState('');
  const [turns, setTurns] = useState(() => (startClaim ? [claimTurn()] : []));
  const startClaimFlow = () => setTurns((t) => (t.some((x) => x.a.action === 'start_claim') ? t : [claimTurn(), ...t]));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const inputRef = useRef(null);

  async function ask(q) {
    const text = (q ?? question).trim();
    if (text.length < 3 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const body = { question: text, ...context, ...(planId ? { plan_id: planId } : {}) };
      const a = await api('/rag/ask', { method: 'POST', body });
      // Keep the last 5 answers, but never drop an in-progress claim flow.
      setTurns((t) => (a.action === 'start_claim' && t.some((x) => x.a.action === 'start_claim')
        ? t
        : [{ q: text, a }, ...t].filter((x, i) => i < 5 || x.a.action === 'start_claim')));
      setQuestion('');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  }

  return (
    <section className="card ask">
      <div className="ask-head">
        <span className="kicon" style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}><Icon name="sparkle" /></span>
        <div><h3 style={{ margin: 0 }}>{title}</h3><span className="small muted">{subtitle || 'Answers come from the policy wording, with the clause cited.'}</span></div>
      </div>
      <form className="ask-form" onSubmit={(e) => { e.preventDefault(); ask(); }}>
        {plans?.length > 0 && (
          <select value={planId} onChange={(e) => setPlanId(e.target.value)} aria-label="Plan">
            <option value="">All plans</option>
            {plans.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        )}
        <input ref={inputRef} id="ask-question" value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={1000}
          placeholder="e.g. Is cataract surgery covered, and after how long?" aria-label="Your question" />
        <button className="btn primary" disabled={busy || question.trim().length < 3}>{busy ? 'Thinking…' : 'Ask'}</button>
      </form>
      {suggestions.length > 0 && turns.length === 0 && (
        <div className="chips" style={{ marginTop: '.7rem' }}>
          {suggestions.map((s) => <button type="button" key={s} className="chip ask-chip" disabled={busy} onClick={() => ask(s)}>{s}</button>)}
        </div>
      )}
      {error && <div className="alert" style={{ marginTop: '.8rem' }}><Icon name="alert" size={18} />{FRIENDLY[error.message] || errorText(error)}</div>}
      {busy && <div className="skeleton" style={{ height: 70, marginTop: '.9rem' }} />}
      {turns.map((t) => <Turn key={t.a.id} turn={t} onStartClaim={startClaimFlow} policyId={context.policy_id} onClaimFiled={onClaimFiled} />)}
      <p className="small muted" style={{ margin: '.8rem 0 0' }}>AI answers can be wrong. The policy wording and your insurer's decision are final. Prices always come from your quote.</p>
    </section>
  );
}
