import { useEffect, useMemo, useRef, useState } from 'react';
import { decodeRoute } from '../../src/activityRoute';
import { buildRouteCourse, pointAlong, routeLengthMeters, type RouteCourseSelection } from '../../src/routeRecords';
import { ApiError, SignedOutError } from './api';
import { RouteCourseMap } from './RouteCourseMap';
import { createRouteRecord, fetchRouteEvidence, type CreateRouteRecord, type RouteEvidence } from './routeRecordsApi';
import { courseDirection, loopDirection, routeDistance } from './routeRecordEditor';
import type { RouteSuggestion } from './routeSuggestions';

interface Props { activityId: string; accountId: string; miles: boolean; onSignedOut: (error?: unknown) => void; suggestion?: RouteSuggestion }
export function RouteRecordCreator({ activityId, accountId, miles, onSignedOut, suggestion }: Props) {
  const [evidence, setEvidence] = useState<RouteEvidence | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    fetchRouteEvidence(activityId, accountId).then(found => {
      if (!live) return;
      if (suggestion && (found.activity_id !== suggestion.activity_id || found.evidence_hash !== suggestion.evidence_hash
        || found.sport !== suggestion.sport || found.timing !== 'recorded')) {
        setError('The recorded route changed. Return to Routes and find segments again to update this suggestion.');
        return;
      }
      setEvidence(found);
    }).catch(reason => {
      if (!live) return;
      if (reason instanceof SignedOutError) onSignedOut(reason);
      else setError('This activity’s route is unavailable. Return to Activity and choose a run or ride with a recorded GPS route.');
    });
    return () => { live = false; };
  }, [activityId, accountId, onSignedOut, suggestion]);
  if (!evidence) return <main className="route-records-page training-frame"><a href="#routes">← Routes</a><h1>New segment</h1><p role={error ? 'alert' : 'status'}>{error ?? 'Loading your activity’s route…'}</p></main>;
  return <Creator key={`${accountId}:${activityId}`} evidence={evidence} accountId={accountId} miles={miles} onSignedOut={onSignedOut} suggestion={suggestion} />;
}

function Creator({ evidence, accountId, miles, onSignedOut, suggestion }: Omit<Props, 'activityId'> & { evidence: RouteEvidence }) {
  const tracks = useMemo(() => decodeRoute(evidence.route), [evidence.route]);
  const initial = suggestion?.selection;
  const [track, setTrack] = useState(initial?.track_index ?? 0);
  const [kind, setKind] = useState<'section' | 'loop'>(initial?.kind ?? 'section');
  const source = tracks[track] ?? [];
  const length = useMemo(() => routeLengthMeters(source), [source]);
  const [start, setStart] = useState(initial?.start_m ?? 0);
  const [end, setEnd] = useState(initial?.end_m ?? length);
  const [reverse, setReverse] = useState(initial?.reverse ?? false);
  const [step, setStep] = useState<'start' | 'finish' | 'review'>(suggestion ? 'review' : 'start');
  const [customName, setName] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<CreateRouteRecord | null>(null);
  const [requiresReload, setRequiresReload] = useState(false);
  const back = useRef<HTMLAnchorElement>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // On mobile, focusing the name would open the keyboard and
  // scroll past the suggested start and finish.
  useEffect(() => { if (suggestion) back.current?.focus(); }, [suggestion]);
  const loopChoice = useMemo(() => {
    try { return { course: buildRouteCourse(evidence.route, { kind: 'loop', track_index: track, start_m: 0 }), reason: null }; }
    catch (reason) { return { course: null, reason: reason instanceof Error ? reason.message : 'This track does not contain an unambiguous complete loop.' }; }
  }, [evidence.route, track, tracks.length]);
  const selection: RouteCourseSelection = { kind, track_index: track, start_m: start, ...(kind === 'section' ? { end_m: end } : {}), reverse };
  const chosen = useMemo(() => {
    try { return { course: buildRouteCourse(evidence.route, { kind, track_index: track, start_m: start, ...(kind === 'section' ? { end_m: end } : {}), reverse }), error: null }; }
    catch (reason) { return { course: null, error: reason instanceof Error ? reason.message : 'Choose a longer stretch of this route.' }; }
  }, [evidence.route, kind, track, start, end, reverse]);
  const points = chosen.course?.points ?? source;
  // Keep a verified place for a rotated or reversed lap. Moving either
  // boundary of a section may put it on a different street.
  const sameCourse = track === initial?.track_index && kind === initial.kind
    && (kind === 'loop' || (start === initial.start_m && end === initial.end_m));
  const place = sameCourse ? suggestion?.preview?.label : undefined;
  const name = customName ?? (place && chosen.course ? `${place.title} · ${courseDirection(chosen.course)}` : '');
  const startAt = kind === 'loop' && chosen.course ? points[0]! : pointAlong(source, start);
  const finishAt = kind === 'loop' ? startAt : pointAlong(source, end);
  const active = step === 'review' ? undefined : step;
  const maximum = kind === 'loop' && loopChoice.course ? loopChoice.course.distance_m : length;
  const distance = chosen.course?.distance_m;
  const canEdit = !pending.current && !busy;
  const steps = kind === 'loop' ? ['Start / finish', 'Review'] : ['Start', 'Finish', 'Review'];
  const stepIndex = step === 'start' ? 0 : step === 'finish' ? 1 : steps.length - 1;
  const direction = loopChoice.course ? loopDirection(loopChoice.course.points) : 'Clockwise';
  function changeKind(value: 'section' | 'loop') {
    setKind(value); setStart(0); setEnd(length); setReverse(false); setStep('start'); setError(null);
  }
  function position(value: number) {
    if (!canEdit) return;
    if (step === 'finish') {
      const next = Math.min(length, Math.max(start + 50, value));
      setEnd(next);
      return next;
    }
    else {
      const next = kind === 'loop' ? Math.max(0, value) % maximum : Math.min(Math.max(0, length - 50), Math.max(0, value));
      setStart(next);
      if (kind === 'section' && value + 50 > end) setEnd(length);
      return next;
    }
  }
  async function save() {
    if (busy || requiresReload || !chosen.course || !name.trim()) return;
    pending.current ??= Object.freeze({ ...selection, id: crypto.randomUUID(), name: name.trim(), activity_id: evidence.activity_id, evidence_hash: evidence.evidence_hash });
    setBusy(true); setError(null);
    try {
      const saved = await createRouteRecord(pending.current, accountId);
      if (alive.current) window.location.hash = `#routes/${encodeURIComponent(saved.id)}`;
    } catch (reason) {
      if (!alive.current) return;
      if (reason instanceof SignedOutError) onSignedOut(reason);
      else if (reason instanceof ApiError && (reason.status === 400 || reason.status === 409)) {
        // A definitive rejection did not save this payload. A changed selection
        // must get a fresh ID; an uncertain transport response keeps the old one.
        pending.current = null;
        if (reason.status === 409) {
          setRequiresReload(true);
          setError('The activity or segment changed before saving. Reload the activity route and choose your line again.');
        } else setError('This segment could not be saved. Go back and adjust its start and finish, then try again.');
      } else setError('The save has not been confirmed. Retry to save this same segment safely. Your name and line are held until the save is confirmed.');
    } finally { if (alive.current) setBusy(false); }
  }
  return <main className="route-records-page training-frame">
    <a href="#routes" ref={back}>← Routes</a>
    <div className="course-heading"><div><p className="lede">{evidence.sport === 'run' ? 'Running' : 'Cycling'}</p><h1>New segment</h1></div><span className="muted">From your recorded activity</span></div>
    <div className="course-editor">
      <div className="course-canvas">
        <RouteCourseMap source={source} snappingSource={kind === 'loop' ? loopChoice.course?.points : undefined} selected={points} loop={kind === 'loop'} start={startAt} finish={finishAt} active={canEdit ? active : undefined} position={step === 'finish' ? end : start} onPosition={position} />
        <p className="course-map-caption">{distance !== undefined ? routeDistance(distance, miles) : 'Choose the marked stretch'} · {kind === 'loop' ? `${reverse ? (direction === 'Clockwise' ? 'Counterclockwise' : 'Clockwise') : direction} · One full lap` : reverse ? 'Reverse direction' : 'Recorded direction'}</p>
      </div>
      <section className="course-controls" aria-label="Create segment">
        <ol className="course-steps">{steps.map((label, i) => <li key={label} aria-current={i === stepIndex ? 'step' : undefined}><span>{i + 1}</span>{label}</li>)}</ol>
        {step !== 'review' ? <>
          <fieldset disabled={!canEdit} className="course-kind"><legend>What would you like to time?</legend>
            <label><input type="radio" name="course-kind" checked={kind === 'section'} onChange={() => changeKind('section')} />Section of route</label>
            <label><input type="radio" name="course-kind" checked={kind === 'loop'} disabled={!loopChoice.course} onChange={() => changeKind('loop')} />Full loop</label>
          </fieldset>
          {!loopChoice.course && <p className="muted course-help">{loopChoice.reason}</p>}
          {tracks.length > 1 && <label className="course-field">Continuous part<select value={track} onChange={event => { const next = Number(event.target.value); setTrack(next); setStart(0); setEnd(routeLengthMeters(tracks[next] ?? [])); setStep('start'); }}>
            {tracks.map((segment, i) => <option key={i} value={i}>Part {i + 1} · {routeDistance(routeLengthMeters(segment), miles)}</option>)}
          </select><span className="muted">GPS gaps cannot be part of a timed segment.</span></label>}
          <h2>{kind === 'loop' ? 'Choose your start / finish' : step === 'start' ? 'Choose your start' : 'Choose your finish'}</h2>
          <p className="muted">Tap the route or drag the {kind === 'loop' ? 'S/F' : step === 'start' ? 'S' : 'F'} marker. Fine-tune with the slider.</p>
          <label className="course-field">{kind === 'loop' ? 'Start / finish position' : step === 'start' ? 'Start position' : 'Finish position'}<output>{routeDistance(step === 'finish' ? end : start, miles)} into {kind === 'loop' ? 'the loop' : 'this part'}</output>
            <input aria-label={kind === 'loop' ? 'Start / finish position' : step === 'start' ? 'Start position' : 'Finish position'} type="range" min={step === 'finish' ? Math.min(length, start + 50) : 0} max={step === 'finish' ? length : Math.max(0, maximum - (kind === 'loop' ? 1 : 50))} step="1" value={step === 'finish' ? end : start} onChange={event => position(Number(event.target.value))} />
          </label>
          {kind === 'loop' && <><p>Start and finish at this same line after one complete lap. Moving the line keeps the full loop.</p><fieldset className="course-kind"><legend>Direction</legend>
            {[false, true].map(value => <label key={String(value)}><input name="course-direction" type="radio" checked={reverse === value} onChange={() => setReverse(value)} />{value ? (direction === 'Clockwise' ? 'Counterclockwise' : 'Clockwise') : direction}</label>)}
          </fieldset></>}
          {chosen.error && (kind === 'loop' || step === 'finish' || length < 50) && <p className="problem" role="status">{chosen.error}</p>}
          <div className="course-actions">{step === 'finish' && <button onClick={() => setStep('start')}>Back</button>}<button className="primary" disabled={kind === 'section' && step === 'start' ? length - start < 50 : !chosen.course} onClick={() => setStep(kind === 'section' && step === 'start' ? 'finish' : 'review')}>{kind === 'section' && step === 'start' ? 'Choose finish' : 'Review segment'}</button></div>
        </> : <>
          <h2>Review your segment</h2>
          <p>{kind === 'loop' ? 'One full loop, starting and finishing at the same line.' : 'The highlighted section, from S to F.'} Attempts must follow the shown direction.</p>
          <label className="course-field">Segment name<input autoFocus={!suggestion} type="text" maxLength={100} value={name} disabled={!canEdit} placeholder="e.g. Lake loop clockwise" onChange={event => setName(event.target.value)} /></label>
          <p className="course-summary">{routeDistance(distance ?? 0, miles)} · {evidence.sport === 'run' ? 'Run' : 'Ride'} · {kind === 'loop' ? 'Full loop' : 'Section'}</p>
          <p className="muted">Saved privately. After saving, you can check your activities and choose whether to share this segment with a private group.</p>
          {evidence.timing === 'unavailable' && <p>This activity has a route but no usable recorded timing. You can save its shape; it will not count as a timed attempt.</p>}
          {error && <p className="problem" role="alert">{error}</p>}
          {requiresReload && <button onClick={() => window.location.reload()}>Reload activity route</button>}
          <div className="course-actions"><button disabled={!canEdit} onClick={() => setStep(suggestion || kind === 'loop' ? 'start' : 'finish')}>{suggestion ? 'Adjust segment' : 'Back'}</button><button className="primary" disabled={busy || requiresReload || !chosen.course || !name.trim()} onClick={() => void save()}>{busy ? 'Saving…' : pending.current ? 'Retry saving segment' : 'Save segment'}</button></div>
        </>}
      </section>
    </div>
  </main>;
}
