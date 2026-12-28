<script lang="ts">
 import { onDestroy, onMount, untrack } from 'svelte';
 import { GUIDE_MIXES, type GuideMix } from '$lib/musicality/guide-monitor';
 import { latestListeningGuide, listeningGuides, waltzCues, voicingCues, type ListeningExample } from '$lib/musicality/listening-cues';
 import { FOUR_NOTE_EXCHANGE, bluesCallNotes, EXCHANGE_TEMPO, EXCHANGE_SWING, type CallVersion } from '$lib/musicality/blues-call';
 import { mixAudio } from '$lib/audio/media-playback';
 import { midiToNoteName } from '$lib/music/intervals';
 import { FLY_SNARE_VARIATION } from '$lib/musicality/scenarios/fly-snare-variation';
 import { RHYTHM_REPLY } from '$lib/musicality/scenarios/rhythm-reply';
 import { REPLY_SWING, SNARE_VARIATIONS, type ReplyTiming } from '$lib/musicality/snare-reply-trial';
 import DrumSpaceTrial from './DrumSpaceTrial.svelte';
 import type { DrumSpaceCondition } from '$lib/musicality/drum-space-trial';
 import { BLUES_LISTENING_BAND, SOLO_ARC_RECIPE } from '$lib/musicality/scenarios/blues-solo-arc';
 import { RHYTHM_LISTENING_BAND, SETUP_SOLO_RECIPE } from '$lib/musicality/scenarios/rhythm-solo-setups';
 import { FLY_LISTENING_BAND, KEYS_ANSWER_RECIPE } from '$lib/musicality/scenarios/fly-keys-answer';
 import { SECTION_MARK_GUIDES, isSectionMarkGuide, type SectionMarkGuide, type SectionMarkGuideId } from '$lib/musicality/section-mark-guides';
 import type { ListeningMark } from '$lib/musicality/listening-feedback';
 import { BLUES_DRUM_SPACE, DRUM_SPACE_RECIPE } from '$lib/musicality/scenarios/blues-drum-space';
 import ListeningDesk from './ListeningDesk.svelte';
 import ListeningScore from './ListeningScore.svelte';
 import ListeningMixer from './ListeningMixer.svelte';
 import type { BackingMixLevels } from '$lib/audio/backing-mix';
 import ListeningArc from './ListeningArc.svelte';
 import { listeningRelease, WALTZ_DIALOGUE, WALTZ_PREVIEW, WALTZ_WALKING, WALTZ_COMPING, WALTZ_CONNECTED, type RollingWaltzMode } from '$lib/musicality/release';
 import { planWaltzVoicing } from '$lib/audio/backing-waltz-voicing';
 import { planWaltzComping } from '$lib/audio/backing-waltz-comping';
 import { planWaltzBass } from '$lib/audio/backing-waltz-bass';
 import { planWaltzSpace } from '$lib/audio/backing-waltz-space';
 import { createListeningFeedback, readListeningFeedback, saveListeningFeedback, serializeListeningFeedback, type ListeningFeedback } from '$lib/musicality/listening-feedback';
 import { page } from '$app/state';
 import { goto } from '$app/navigation';
 import { LISTENING_SCENARIOS } from '$lib/musicality/listening-scenarios';
 import { LISTENING_TUNES, assessCuratedListeningTune, assessListeningTune, type ListeningTuneSession } from '$lib/musicality/listening-tunes';
 import { createListeningPlayer, type ListeningSnapshot } from '$lib/musicality/listening-player';
 import { describeMusicianDecisions, describePerformanceArc } from '$lib/musicality/musician-decisions';
 import { getListeningReviewExtent, selectListeningReviewBar } from '$lib/musicality/listening-review';
 import { createListeningLibrary, type ListeningLibrarySnapshot } from '$lib/musicality/listening-library';
 import { getAllTunes, isCuratedTuneId } from '$lib/tunes/book-loader';
 import { getLastUserId, getScopeGeneration } from '$lib/persistence/user-scope';
 import { awaitHydration } from '$lib/state/hydration';
 import type { Tune } from '$lib/types/tune';
 import { getBackingMix } from '$lib/audio/backing-track';
 import { BACKING_STYLES } from '$lib/audio/backing-styles';
 import { assessTerminalArrangement } from '$lib/audio/backing-terminal';
 import { settings } from '$lib/state/settings.svelte';
 import { PITCH_CLASSES, type PitchClass } from '$lib/types/music';
 import type { BackingStyle, BackingInstrument } from '$lib/types/instruments';
 let { buildVersion, detailed = false, initialGuide, previewOption, previewTune }: {
  buildVersion: string;
  detailed?: boolean;
  initialGuide?: ListeningExample;
  previewOption?: Pick<Tune, 'id' | 'title'>;
  previewTune?: Tune;
 } = $props();
 const defaultTune = LISTENING_TUNES.find(tune=>tune.title==='Mankunku Blues') ?? LISTENING_TUNES[0];
 const preview = untrack(() => $state.snapshot(previewTune));
 const initialTune = preview ?? defaultTune;
 let tuneId = $state(initialTune.id);
 let key = $state<PitchClass>(initialTune.key);
 let style = $state<BackingStyle>(settings.backingStyle);
 let keyboard = $state<BackingInstrument>('piano');
 const keyboardLabel = $derived(keyboard === 'organ' ? 'Organ' : 'Piano');
 let tempo = $state(preview ? 96 : 140);
 let solos = $state(preview ? 1 : 2);
 let playHeads = $state(!!preview);
 let rollingWaltz = $state(!!preview);
 let phrasing = $state(!!preview);
 let waltzVersion = $state<Exclude<RollingWaltzMode,true>>(preview ? 'connected' : 'phrased');
 let saxGain = $state(1);
 const mode = 'coordinated' as const;
 let energySeed = $state(0);
 let selectedExample = $state<ListeningExample | null>(null);
 let variation = $state(0);
 const exchangeGuide = $derived(selectedExample === 'four-note-exchange');
 let exchangeVersion = $state<CallVersion>('opening');
 let micTake = $state(false);
 let recordingUrl = $state('');
 let recordingExtension = $state('');
 let recordingRequest = 0;
 function clearRecording() {
  recordingRequest++;
  if (recordingUrl) URL.revokeObjectURL(recordingUrl);
  recordingUrl = '';
 }
 async function captureRecording() {
  const request = recordingRequest;
  const blob = await player.recording();
  if (request !== recordingRequest) return;
  if (!blob?.size) { feedbackError = 'The browser returned an empty recording.'; return; }
  recordingExtension = blob.type.includes('mp4') ? 'mp4' : blob.type.includes('ogg') ? 'ogg' : 'webm';
  recordingUrl = URL.createObjectURL(blob);
 }
 const variedGuide = $derived(selectedExample === 'fly-snare-variation');
 /** The Rhythm Changes guide: the drummer sets up each new section as hard as the sax is playing. */
 const setupGuide = $derived(selectedExample === 'soloist-setups');
 /** The Fly Me to the Moon guide: the piano answers the sax when a phrase ends. */
 const keysGuide = $derived(selectedExample === 'keys-answer');
 const followGuide = $derived(selectedExample === 'soloist-follow' || setupGuide || keysGuide);
 /** Which band the soloist-following guide plays: the one that hears the sax, or the released one. */
 let bandListens = $state(true);
 let showGuideNotes = $state(false);
 let guideMix = $state<GuideMix>('mix');
 /** Choose the full mix, band only or sax only. While a take plays the choice is kept only if the player accepts it; otherwise it is kept for the next take. */
 function selectGuideMix(mix: GuideMix): void {
  if (guideMix === mix || (snapshot.status === 'playing' && !player.setGuideMix(mix))) return;
  guideMix = mix;
 }
 /** The graded section fills, one guide per style. */
 const markGuide = $derived(selectedExample && isSectionMarkGuide(selectedExample) ? selectedExample : null);
 /** Which band a section-fill guide plays: the one with the graded fills, or the released one. */
 let gradedMarks = $state(true);
 const blindTrial = $derived(selectedExample === 'blues-drum-space' || selectedExample === 'rhythm-reply');
 /**
  * Load a listening guide: clear the current take, select the example and set
  * the tune, key, style, tempo, solo choruses, energy seed and ending its
  * recipe names. Some guides also set the keyboard to piano and switch their
  * comparison to the listening or graded band.
  */
 function loadReleaseExample(example: ListeningExample) {
  clearTake();
  showGuideNotes = false;
  selectedExample = example;
  if (isSectionMarkGuide(example)) {
   const guide: SectionMarkGuide = SECTION_MARK_GUIDES[example];
   tuneId = guide.tuneId; key = guide.key ?? LISTENING_TUNES.find(tune => tune.id === guide.tuneId)!.key;
   style = guide.style; tempo = guide.tempo; solos = guide.solos; energySeed = guide.seed;
   keyboard = 'piano'; ending = 'continue'; gradedMarks = true; return;
  }
  if (example === 'four-note-exchange') {
   tuneId = FOUR_NOTE_EXCHANGE.id; key = FOUR_NOTE_EXCHANGE.key; style = 'swing'; tempo = EXCHANGE_TEMPO;
   solos = 1; energySeed = 83; keyboard = 'piano'; ending = 'continue'; return;
  }
  if (example === 'fly-snare-variation' || example === 'rhythm-reply') {
   const chart = example === 'fly-snare-variation' ? FLY_SNARE_VARIATION : RHYTHM_REPLY;
   variation = 0;
   tuneId = chart.id; key = chart.key; style = 'swing'; tempo = 120; solos = 1;
   energySeed = 83; keyboard = 'piano'; ending = 'continue'; return;
  }
  if (example === 'keys-answer') {
   tuneId = FLY_LISTENING_BAND.id; key = FLY_LISTENING_BAND.key; style = 'swing'; tempo = KEYS_ANSWER_RECIPE.tempo; solos = KEYS_ANSWER_RECIPE.choruses;
   energySeed = KEYS_ANSWER_RECIPE.seed; keyboard = 'piano'; ending = 'continue'; bandListens = true; return;
  }
  if (example === 'soloist-setups') {
   tuneId = RHYTHM_LISTENING_BAND.id; key = RHYTHM_LISTENING_BAND.key; style = 'swing'; tempo = SETUP_SOLO_RECIPE.tempo; solos = SETUP_SOLO_RECIPE.choruses;
   energySeed = SETUP_SOLO_RECIPE.seed; keyboard = 'piano'; ending = 'continue'; bandListens = true; return;
  }
  if (example === 'soloist-follow') {
   tuneId = BLUES_LISTENING_BAND.id; key = BLUES_LISTENING_BAND.key; style = 'swing'; tempo = SOLO_ARC_RECIPE.tempo; solos = SOLO_ARC_RECIPE.choruses;
   energySeed = SOLO_ARC_RECIPE.seed; keyboard = 'piano'; ending = 'continue'; bandListens = true; return;
  }
  if (example === 'blues-drum-space') {
   tuneId = BLUES_DRUM_SPACE.id; key = BLUES_DRUM_SPACE.key; style = 'swing'; tempo = DRUM_SPACE_RECIPE.tempo; solos = 1;
   energySeed = DRUM_SPACE_RECIPE.seed; keyboard = 'piano'; ending = 'continue'; return;
  }
  if (example === 'synthetic-sax') {
   tuneId = 'scenario-synthetic-sax'; key = 'C'; style = 'swing'; tempo = 120; solos = 1; energySeed = 0; ending = 'continue';
   return;
  }
  if (example === 'ride-form' || example === 'extended-fill') {
   tuneId = 'scenario-all-the-things-you-are'; key = 'Ab'; style = 'straight';
   tempo = 144; solos = 1; energySeed = example === 'extended-fill' ? 11 : 1; ending = 'continue';
   return;
  }
  if (example === 'three-over-four') {
   tuneId = 'scenario-fly-me-to-the-moon'; key = 'C'; style = 'straight';
   tempo = 144; solos = 1; energySeed = 9; ending = 'continue';
   return;
  }
  if (example === 'drum-echo' || example === 'drum-echo-standard') {
   const flyMe = example === 'drum-echo';
   tuneId = flyMe ? 'scenario-fly-me-to-the-moon' : 'scenario-all-the-things-you-are';
   key = flyMe ? 'C' : 'Ab'; style = 'swing'; tempo = 152; solos = 1;
   energySeed = flyMe ? 14 : 6; ending = 'continue';
   return;
  }
  if (example === 'ballad-outline') {
   tuneId = 'scenario-fly-me-to-the-moon'; key = 'C'; style = 'ballad';
   tempo = 112; solos = 1; energySeed = 10; ending = 'continue';
   return;
  }
  if (example === 'bossa-long-short') {
   tuneId = 'scenario-all-the-things-you-are'; key = 'Ab'; style = 'bossa-nova';
   tempo = 160; solos = 1; energySeed = 16; ending = 'continue';
   return;
  }
  if (example === 'rim-backbeat' || example === 'common-bass-pedal') {
   const tune = LISTENING_TUNES.find(tune => tune.title === 'Rhythm Changes')!;
   const rimBackbeat = example === 'rim-backbeat';
   tuneId = tune.id; key = tune.key; style = rimBackbeat ? 'straight' : 'swing';
   tempo = 160; solos = 1; energySeed = rimBackbeat ? 8 : 0; ending = 'continue';
   return;
  }
  if (example === 'quarter-pedal') {
   tuneId = defaultTune.id; key = defaultTune.key; style = 'ballad';
   tempo = 92; solos = 1; energySeed = 9; ending = 'continue';
   return;
  }
  if (example === 'dotted-quarter') {
   tuneId = 'scenario-fly-me-to-the-moon'; key = 'C'; style = 'straight';
   tempo = 144; solos = 1; energySeed = 11; ending = 'continue';
   return;
  }
  if (example === 'quarter-anticipation' || example === 'eighth-anticipation') {
   const bossa = example === 'eighth-anticipation';
   tuneId = bossa ? 'scenario-all-the-things-you-are' : 'scenario-fly-me-to-the-moon';
   key = bossa ? 'Ab' : 'C';
   style = bossa ? 'bossa-nova' : 'swing';
   tempo = 144;
   solos = 1;
   energySeed = bossa ? 0 : 7;
   ending = 'continue';
   return;
  }
  const rideTriplet = example === 'ride-triplet';
  const keyboardHandoff = example === 'keyboard-handoff';
  const melodic = example === 'melodic-handoff';
  const displaced = example === 'displaced-answer';
  const memory = example === 'rhythm-memory';
  const exampleStyle = example === 'bossa-handoff' ? 'bossa-nova' : example === 'ballad-handoff' ? 'ballad' : rideTriplet || keyboardHandoff || melodic || displaced || memory ? 'swing' : example === 'ballad-solo' ? 'ballad' : example;
  const bridge = example === 'swing';
  const tune = LISTENING_TUNES.find(tune => tune.title === (bridge ? 'Rhythm Changes' : 'Mankunku Blues'))!;
  tuneId = tune.id;
  key = tune.key;
  style = exampleStyle;
  tempo = example === 'bossa-handoff' ? 112 : example === 'ballad-handoff' ? 92 : keyboardHandoff ? 144 : melodic || displaced ? 128 : memory ? 144 : example === 'ballad-solo' ? 92 : bridge ? 176 : exampleStyle === 'straight' ? 136 : exampleStyle === 'ballad' ? 80 : 128;
  solos = bridge ? 1 : 2;
  ending = 'continue';
  energySeed = rideTriplet ? 2 : example === 'bossa-handoff' ? 7 : keyboardHandoff ? 57 : melodic ? 29 : memory ? 14 : exampleStyle === 'straight' ? 12 : 3;
 }
 function playNewVariation() {
  if (busy) return;
  const change = 1 + crypto.getRandomValues(new Uint32Array(1))[0] % (SNARE_VARIATIONS - 1);
  variation = (variation + change) % SNARE_VARIATIONS;
  void play();
 }
 function newEnergyArc() { clearTake(); energySeed = crypto.getRandomValues(new Uint32Array(1))[0]; }
 let monitorMix = $state(getBackingMix());
 function changeMix(mix: BackingMixLevels) {
  if (snapshot.status === 'playing' && !player.setMix(mix)) return;
  monitorMix = mix;
 }
 let ending = $state<'continue' | 'hold-release'>('continue');
 const styles: {value:BackingStyle;label:string;character:string}[] = [
  {value:'swing',label:'Swing',character:'Walking bass, swung phrasing and ride-led time.'},
  {value:'straight',label:'Straight',character:'Even eighths with a clear bass pulse.'},
  {value:'bossa-nova',label:'Bossa nova',character:'Clave, even eighths and root–fifth bass.'},
  {value:'ballad',label:'Ballad',character:'Sustained chords, two-feel bass and a quieter kit.'}
 ];
 let library = $state.raw<ListeningLibrarySnapshot>({tunes:[],error:null});
 let libraryLoaded = $state(false);
 const scenario = $derived(LISTENING_SCENARIOS.find(entry => entry.tune.id === tuneId));
 const fixedChart = $derived(isCuratedTuneId(tuneId) || !!scenario);
 const bookEntries = $derived(library.tunes.flatMap(tune => {
  if (!tune || typeof tune !== 'object') return [];
  const row = tune as Record<string,unknown>;
  if (typeof row.id !== 'string' || !row.id || row.id === previewOption?.id || isCuratedTuneId(row.id) || LISTENING_SCENARIOS.some(entry => entry.tune.id === row.id)) return [];
  return [{id:row.id,title:typeof row.title==='string' && row.title.trim() ? row.title.slice(0,200) : 'Untitled saved chart',tune}];
 }));
 const unreadableBookEntries = $derived(library.tunes.some(tune=>!tune || typeof tune!=='object' || typeof (tune as Record<string,unknown>).id!=='string' || !(tune as Record<string,unknown>).id));
 const selectedBookEntry = $derived(preview?.id === tuneId ? {tune:preview} : bookEntries.find(tune=>tune.id===tuneId));
 const admission = $derived(fixedChart
  ? assessCuratedListeningTune({tuneId,key,soloChoruses:solos,...(markGuide ? {fullScore:true as const} : {})})
  : assessListeningTune(selectedBookEntry?.tune,{key,soloChoruses:solos}));
 const session = $derived(admission.ok ? admission.session : null);
 // Player publications replace the whole snapshot; this component never edits
 // its children. Keep immutable generated evidence at its original identity
 // instead of wrapping it in a new nested proxy on every clock/meter poll.
 let snapshot = $state.raw<ListeningSnapshot>({status:'idle',generated:null,params:null,ppq:192,startAudioTime:null,audioTime:null,elapsedBeats:0,durationBeats:0,barIndex:null,ending:false,error:null});
 const player = createListeningPlayer({onChange: next => {
  snapshot = next;
  if (exchangeGuide && next.status === 'completed') void captureRecording();
 }});
 let takeScope = '';
 let takeSession = $state<ListeningTuneSession | null>(null);
 let takeSource = $state<Pick<Tune,'id'|'title'|'composer'|'source'> | null>(null);
 const shownBookEntries = $derived(takeSource && takeSource.id !== preview?.id && !bookEntries.some(entry=>entry.id===takeSource?.id)
  ? [...bookEntries,{id:takeSource.id,title:takeSource.title,tune:undefined}] : bookEntries);
 let marks = $state<{barIndex:number;elapsedBeats:number;note:string}[]>([]);
 let note = $state('');
 let notesPanel = $state<HTMLDetailsElement>();
 let pinnedBarIndex = $state<number | null>(null);
 let verdict = $state<'promising'|'needs-work'|'unsure'>('unsure');
 let feedback = $state<ListeningFeedback[]>([]);
 let showArchive = $state(false);
 let feedbackMessage = $state('');
 let feedbackError = $state('');
 let reviewBarIndex = $state<number | null>(null);
 let reviewSlider = $state<HTMLInputElement>();
 const busy = $derived(snapshot.status === 'playing' || snapshot.status === 'loading');
 const shownSession = $derived(takeSession ?? session);
 const reviewExtent = $derived(takeSession ? getListeningReviewExtent(snapshot, takeSession.bars.length) : null);
 const selectedMeter = $derived((selectedBookEntry?.tune as Partial<Tune> | undefined)?.timeSignature);
 const waltz = $derived(shownSession ? shownSession.phrase.timeSignature[0] === 3
  : selectedMeter?.[0] === 3 && selectedMeter[1] === 4);
 const hasHeads = $derived(waltz && shownSession?.phrase.notes.some(note => note.pitch !== null));
 const waltzMode = $derived(waltz && rollingWaltz ? (phrasing ? waltzVersion : true as const) : undefined);
 const release = $derived(listeningRelease(waltzMode));
 const releaseLabel = $derived(release.version + (typeof waltzMode==='string' ? ' preview' : ''));
 const withHeads = $derived(hasHeads && playHeads);
 // The fader belongs to a sounding virtual part. Leave it in place through
 // rests within a melody pass, including while muted, but never in a trio pass.
 const sax = $derived.by(() => {
  const {params, status, barIndex, ending} = snapshot;
  if (!params?.syntheticSax || status !== 'playing' || barIndex === null || ending) return;
  const pass = params.phrase.performanceForm?.choruses.find(c => c.startBar <= barIndex && c.endBarExclusive > barIndex);
  const beats = params.phrase.timeSignature[0];
  if (!pass || !params.phrase.notes.some(n => {
   const beat = n.offset[0] * 4 / n.offset[1];
   return n.pitch !== null && beat >= pass.startBar * beats && beat < pass.endBarExclusive * beats;
  })) return;
  return { gain:saxGain, change:(level:number) => { if (player.setSaxGain(level)) saxGain = level; } };
 });
 const endingSupported = $derived(!waltz && (style === 'swing' || style === 'straight' || style === 'ballad' || style === 'bossa-nova'));
 const endingAssessment = $derived(endingSupported && ending === 'hold-release' && session
  ? assessTerminalArrangement(session.phrase.harmony, BACKING_STYLES[style], {
   phraseId: session.phrase.id, tempo, ppq: 192, beatsPerBar: 4, swing: settings.swing,
   sectionMap: session.phrase.sectionMap, performanceForm: session.phrase.performanceForm, ensemble: {},
   terminalArrangement: { ending: 'hold-release', melody: session.phrase.notes }
  }) : null);
 const tempoUnavailable = $derived(!Number.isFinite(tempo) || tempo < 40 || tempo > 240 ? 'Set a tempo from 40 to 240 BPM in the detailed listening tools.' : null);
 const endingUnavailable = $derived(endingAssessment?.available === false ? endingAssessment.reason : null);
 const selectedReviewBar = $derived(!detailed && !waltz ? null : busy ? pinnedBarIndex : selectListeningReviewBar(reviewBarIndex ?? pinnedBarIndex, reviewExtent));
 const displayBarIndex = $derived(selectedReviewBar ?? snapshot.barIndex);
 const phraseLabel = $derived.by(() => {
  if (displayBarIndex === null || !snapshot.generated || snapshot.params?.orchestration !== 'coordinated') return '';
  const plan = snapshot.generated.ensemblePlan?.bars.find(entry => entry.barIndex === displayBarIndex);
  const intent = plan && ({
   support: 'Support the melody', leave_space: 'Leave room in the phrase', build: 'Build the phrase',
   release: 'Ease back', answer: 'Make room for an answer', mark_form: 'Mark the change of section'
  })[plan.phraseIntent];
  const barInPhrase = decisions.find(card => card.phrasePosition)?.phrasePosition;
  const position = barInPhrase ? `Bar ${barInPhrase} of 8` : '';
  return [intent && `Phrase aim · ${intent}`, position].filter(Boolean).join(' · ');
 });
 const cues = $derived.by(() => {
  if (waltzMode==='connected' && shownSession) return voicingCues(shownSession.bars,planWaltzVoicing(shownSession.phrase));
  if (waltz && shownSession && rollingWaltz) return waltzCues(shownSession.bars,phrasing,
   waltzMode==='dialogue' ? planWaltzSpace(shownSession.phrase,0) : undefined,
   waltzMode==='walking' ? planWaltzBass(shownSession.phrase,0) : undefined,
   waltzMode==='comping' ? planWaltzComping(shownSession.phrase,0) : undefined);
  if (!selectedExample || (exchangeGuide && micTake)) return [];
  const marked = listeningGuides[selectedExample];
  if (!followGuide || bandListens) return marked;
  // Keep the same comparison points without attributing replies to the control take.
  return marked.map(cue => ({ ...cue, note: cue.note.startsWith('Sax ') ? cue.note
   : keysGuide ? (cue.first === 77 ? 'Piano rests' : 'Hear the piano')
   : setupGuide ? 'Hear the drums' : 'Hear the trio' }));
 });
 const performedBar = $derived((displayBarIndex ?? -1) + 1);
 const upcomingCue = $derived(cues.find(cue => cue.last >= performedBar));
 const previousCue = $derived(cues.find(cue => cue.last === performedBar - 1));
 const nextCue = $derived(upcomingCue && upcomingCue.first <= performedBar ? upcomingCue : previousCue ?? upcomingCue);
 const cueBar = $derived(nextCue && shownSession?.bars[nextCue.first - 1]);
 const cueDistance = $derived(nextCue ? nextCue.first - performedBar : 0);
 const cueHeading = $derived(!performedBar ? 'Listen for' : nextCue === previousCue && previousCue ? 'Just heard' : cueDistance <= 0 ? (selectedReviewBar !== null ? 'Marked passage' : 'Listen here')
  : cueDistance <= 4 ? `In ${cueDistance} ${cueDistance === 1 ? 'bar' : 'bars'}` : 'Up next');
 const reviewValue = $derived(selectedReviewBar ?? reviewExtent?.lastBarIndex ?? 0);
 const reviewValueBar = $derived(shownSession?.bars[reviewValue]);
 const reviewValueText = $derived(reviewValueBar ? `Bar ${reviewValue+1} · ${passName(reviewValueBar.context.chorusIndex)} · ${reviewValueBar.sectionLabel}` : '');
 const bar = $derived(displayBarIndex === null ? null : shownSession?.bars[displayBarIndex]);
 const chorus = $derived(shownSession?.phrase.performanceForm.choruses[bar?.context.chorusIndex ?? 0]);
 const shownBars = $derived(shownSession && chorus ? shownSession.bars.slice(chorus.startBar,chorus.endBarExclusive) : []);
 // Clock and meter polls replace snapshot every 40 ms. Select the stable
 // evidence/context first so unchanged values do not rerun the presenters.
 const decisionGenerated = $derived(snapshot.generated);
 const decisionPpq = $derived(snapshot.ppq);
 const decisionStyle = $derived(snapshot.params?.style ?? style);
 const decisionMode = $derived(snapshot.params?.orchestration ?? mode);
 const playbackBarIndex = $derived(snapshot.barIndex);
 /** The musicians' decisions described for one bar of the generated take. Empty for a 3/4 take, before anything is generated, or with no bar. */
 function decisionsAt(barIndex: number | null) {
  return !waltz && decisionGenerated && barIndex !== null ? describeMusicianDecisions(decisionGenerated,{barIndex,ppq:decisionPpq,beatsPerBar:4,style:decisionStyle,orchestration:decisionMode}) : [];
 }
 // Review changes only presentation; exported playback decisions keep their original clock cursor.
 const playbackDecisions = $derived(decisionsAt(playbackBarIndex));
 const decisions = $derived(selectedReviewBar === null ? playbackDecisions : decisionsAt(selectedReviewBar));
 const performanceArc = $derived(!waltz && decisionGenerated && displayBarIndex !== null ? describePerformanceArc(decisionGenerated,{barIndex:displayBarIndex,ppq:decisionPpq,beatsPerBar:4,style:decisionStyle,orchestration:decisionMode}) : null);
 const position = $derived(bar ? `${passName(bar.context.chorusIndex)} · ${bar.sectionLabel} · Bar ${bar.context.barInChorus+1} of ${bar.context.barsInChorus}` : 'Ready to listen');
 function passName(index:number):string { if (shownSession?.phrase.performanceForm.choruses.length === 1 && shownSession.phrase.performanceForm.choruses[0].role === 'solo') return 'Solo'; return index === 0 ? 'Head in' : index === (shownSession?.phrase.performanceForm.choruses.length ?? 0)-1 ? 'Head out' : `Solo ${index}`; }
 /** Stop the player and reset everything tied to the current take: guide mix, recording, selected example, marks, note, verdict, review position and the snapshot's take data. */
 function clearTake(): void { guideMix = 'mix'; clearRecording(); exchangeVersion='opening'; micTake=false; selectedExample=null;pinnedBarIndex=null;feedbackMessage='';feedbackError='';verdict='unsure';reviewBarIndex=null;player.stop();snapshot={...player.snapshot(),status:'idle',generated:null,params:null,barIndex:null,startAudioTime:null,provenance:undefined,outputSignal:undefined};takeSession=null;takeSource=null;marks=[];note=''; }
 function changeArrangement() { ending='continue';clearTake(); }
 /**
  * Select a tune by id. Choosing the private preview chart before it is loaded
  * navigates to fetch it; once loaded it sets its key, 96 BPM, one solo and
  * the connected rolling waltz with heads. A guide's own chart loads that
  * guide (all but the four-note exchange only outside the detailed view). Any
  * other tune takes its own key (C when unknown), caps the solos for a
  * scenario and puts a 3/4 chart on the fixed trio without heads. Every path
  * but the navigation clears the current take.
  */
 function changeTune(id: string): void {
  if (id === previewOption?.id && !preview) {
   // Fetch the private chart only when chosen, leaving any guide hash behind.
   const url = new URL(page.url.href);
   url.searchParams.set('tune', id);
   if (detailed) url.searchParams.set('view', 'studio');
   else url.searchParams.delete('view');
   url.hash = '';
   void goto(url);
   return;
  }
  tuneId = id;
  if (preview && id === preview.id) {
   key = preview.key;
   tempo = 96;
   solos = 1;
   playHeads = true;
   rollingWaltz = true;
   phrasing = true;
   waltzVersion = 'connected';
   clearTake();
   return;
  }
  if (tuneId === FOUR_NOTE_EXCHANGE.id) { loadReleaseExample('four-note-exchange'); return; }
  if (!detailed && tuneId === FLY_SNARE_VARIATION.id) { loadReleaseExample('fly-snare-variation'); return; }
  if (!detailed && tuneId === RHYTHM_REPLY.id) { loadReleaseExample('rhythm-reply'); return; }
  if (!detailed && tuneId === BLUES_DRUM_SPACE.id) { loadReleaseExample('blues-drum-space'); return; }
  if (!detailed && tuneId === BLUES_LISTENING_BAND.id) { loadReleaseExample('soloist-follow'); return; }
  if (!detailed && tuneId === RHYTHM_LISTENING_BAND.id) { loadReleaseExample('soloist-setups'); return; }
  if (!detailed && tuneId === FLY_LISTENING_BAND.id) { loadReleaseExample('keys-answer'); return; }
  const source = scenario?.tune ?? (isCuratedTuneId(tuneId) ? LISTENING_TUNES.find(t=>t.id===tuneId) : selectedBookEntry?.tune as Partial<Tune> | undefined);
  if (scenario) solos = Math.min(solos, scenario.maxSolos);
  if (selectedMeter?.[0] === 3) { rollingWaltz = false; playHeads = false; phrasing = false; }
  key=source?.key && PITCH_CLASSES.includes(source.key) ? source.key : 'C';
  clearTake();
 }
 const book = createListeningLibrary({
  read: () => {
   // A loop-guarded account switch may return page data before the realm reloads.
   if ((page.data.user?.id ?? null) !== getLastUserId()) throw new Error('Tune-book namespace changed');
   return getAllTunes();
  },
  whenHydrated: awaitHydration,
  scope: () => JSON.stringify([getLastUserId(),getScopeGeneration()]),
  onChange: next => { library=next;libraryLoaded=true; },
  onAccountChange: () => {
   feedback=[];showArchive=false;clearTake();refreshFeedback();
   if (!fixedChart || takeSource) {
    clearTake();tuneId=defaultTune.id;key=defaultTune.key;
   }
  }
 });
 $effect(() => {
  const accountId=page.data.user?.id ?? 'anon';
  void page.data.session?.expires_at;
  untrack(()=>book.refresh(accountId));
 });
 /**
  * Start a take of the selected session. Captures a copy of the session and
  * the account scope, resets marks, note and verdict, picks the solo options
  * and swing for the selected guide or trial, and hands the player the phrase,
  * style, tempo, keyboard, volume and monitor mix. Does nothing without a
  * session or while the tempo or the chosen ending is unavailable.
  */
 async function play(trial?: DrumSpaceCondition | ReplyTiming, version: CallVersion = exchangeVersion, microphone = false) {
  if(!session || endingUnavailable || tempoUnavailable) return;
  takeScope=JSON.stringify([getLastUserId(),getScopeGeneration()]);const captured=structuredClone(session);pinnedBarIndex=null;feedbackMessage='';feedbackError='';verdict='unsure';reviewBarIndex=null;marks=[];note='';
  if (exchangeGuide) {
   clearRecording();
   exchangeVersion = version;
   micTake = microphone;
   const notes = microphone ? [] : bluesCallNotes(version);
   captured.phrase.notes = notes;
   captured.performedScore!.sections[0].notes = notes;
   captured.phrase.id = FOUR_NOTE_EXCHANGE.id;
  }
  takeSession=captured;
  takeSource=fixedChart ? null : {id:tuneId,title:captured.tune.title,composer:captured.tune.composer,source:captured.tune.source};
  const saxVoice = settings.instrumentId === 'alto-sax' || settings.instrumentId === 'soprano-sax' ? settings.instrumentId : 'tenor-sax';
  if (followGuide) showGuideNotes = false;
  const solo = exchangeGuide ? { exactMotifEcho: version === 'echo', motifInput: microphone ? 'microphone' as const : 'tenor' as const, ...(microphone ? {} : { syntheticSax: 'tenor-sax' as const }) }
   : variedGuide ? { snareVariation: variation }
   : trial === 'first-breath' || trial === 'one-bar-later' ? { snareReplyTrial: trial }
   // The piano-answer guide compares two bands that both hear the sax. Only the keyboard's new listening is switched.
   : followGuide ? { soloFollowTrial: bandListens || keysGuide ? 'following' as const : 'form-only' as const,
     soloFollowSolo: keysGuide ? 'keys-answer' as const : setupGuide ? 'soloist-setups' as const : 'soloist-follow' as const,
     ...(keysGuide && bandListens ? { soloistKeys: true as const } : {}) }
   : trial ? { drumSpaceTrial: trial } : withHeads ? { syntheticSax: 'tenor-sax' as const }
   : captured.performedScore && !markGuide ? { syntheticSax: saxVoice as typeof saxVoice } : {};
  const swing = exchangeGuide ? EXCHANGE_SWING : variedGuide || selectedExample === 'rhythm-reply' ? REPLY_SWING : keysGuide ? KEYS_ANSWER_RECIPE.swing : setupGuide ? SETUP_SOLO_RECIPE.swing : followGuide ? SOLO_ARC_RECIPE.swing : trial ? DRUM_SPACE_RECIPE.swing : settings.swing;
  await player.start({ ...solo, ...('syntheticSax' in solo && solo.syntheticSax ? {saxGain} : {}),
   ...(waltzMode ? {rollingWaltz:waltzMode} : {}), ...(markGuide && gradedMarks ? { sectionMarks: 'graded' as const } : {}), ...(waltz ? {} : { performanceEnergySeed: energySeed, orchestration: mode }),
   phrase: captured.phrase, style: waltz ? 'swing' : style, tempo, swing,
   instrument: keyboard, volume: settings.backingTrackVolume, mix: { ...$state.snapshot(monitorMix) },
   ...(endingSupported && ending === 'hold-release' ? { ending } : {}) }, guideMix);
 }
 function saveTrial(take: ListeningSnapshot, note: string, trialMarks: ListeningMark[], rating: ListeningFeedback['verdict']) {
  if (!takeSession || (page.data.user?.id ?? null) !== getLastUserId() || takeScope !== JSON.stringify([getLastUserId(), getScopeGeneration()])) return false;
  try {
   const record = createListeningFeedback({ playback: take, session: takeSession, buildVersion, marks: trialMarks, note, verdict: rating });
   feedback = saveListeningFeedback(localStorage, record); return true;
  } catch { return false; }
 }
 function mark() { if(selectedReviewBar === null && snapshot.barIndex !== null) {marks=[...marks.slice(-49),{barIndex:snapshot.barIndex,elapsedBeats:snapshot.elapsedBeats,note:note.trim()}];note='';} }
 function markMoment() { mark();if(notesPanel) notesPanel.open=true; }
 function annotateMark(index:number,value:string) { marks=marks.map((mark,i)=>i===index?{...mark,note:value.slice(0,500)}:mark); }
 function reviewBar(requested: number, focus = false) {
  reviewBarIndex=selectListeningReviewBar(requested, reviewExtent);
  if(reviewBarIndex !== null && focus) reviewSlider?.focus();
 }
 /**
  * Download the current take as a JSON file: build version, verdict and note,
  * whether the take completed, the session's bars, the playback snapshot, the
  * decisions at the playback bar, the marks, and the reviewed bar when one is
  * selected. Does nothing before a take has generated events.
  */
 function exportTake() {
  if(!snapshot.generated || !takeSession) return;
  const content={version:1,buildVersion,feedback:{verdict,note:note.trim()},completion:snapshot.status==='completed'?'complete':'partial',session:{tuneId:takeSession.tune.id,headBars:takeSession.headBars,chorusBars:takeSession.chorusBars,soloChoruses:takeSession.soloChoruses,bars:takeSession.bars,...(takeSource ? {source:takeSource} : {})},playback:snapshot,decisions:playbackDecisions,marks,...(selectedReviewBar === null ? {} : {review:{barIndex:selectedReviewBar,decisions}})};
  const url=URL.createObjectURL(new Blob([JSON.stringify(content,null,2)],{type:'application/json'}));
  const a=document.createElement('a');a.href=url;a.download=`musicality-${takeSession.tune.id}-${waltz ? 'basic' : snapshot.params?.orchestration}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
 function pin() { if(snapshot.barIndex!==null && snapshot.generated) pinnedBarIndex=snapshot.barIndex; }
 function follow() { pinnedBarIndex=null;reviewBarIndex=null; }
 function refreshFeedback() { try { if((page.data.user?.id??null)!==getLastUserId()) throw new Error('Account changed'); feedback=readListeningFeedback(localStorage); } catch { feedback=[];feedbackError='Saved feedback is unavailable in this browser. You can still export a take.'; } }
 let feedbackReady = $state(false);
 onMount(() => { energySeed = crypto.getRandomValues(new Uint32Array(1))[0]; refreshFeedback(); feedbackReady = true; if (initialGuide) loadReleaseExample(initialGuide); });
 const feedbackBlockedReason = $derived(!feedbackReady ? 'Preparing listening notes…'
  : snapshot.status === 'loading' ? 'Preparing audio. You can save once playback begins.'
  : !takeSession || !snapshot.generated ? 'Play a take to attach your notes to its release and settings.'
  : snapshot.barIndex === null || snapshot.elapsedBeats <= 0 ? 'Wait for the first bar after the count-in.'
  : null);
 function saveFeedback() {
  feedbackMessage='';feedbackError='';
  if(!takeSession || feedbackBlockedReason) return;
  if((page.data.user?.id??null)!==getLastUserId()||takeScope!==JSON.stringify([getLastUserId(),getScopeGeneration()])) {
   feedbackError='Your account changed during this take. Export the take to keep your notes, then reload before saving another take.';return;
  }
  let record: ListeningFeedback;
  try {
   record=createListeningFeedback({playback:snapshot,session:takeSession,buildVersion,marks:$state.snapshot(marks),note,verdict},{allowPlaying:true});
  } catch {
   feedbackError='This take does not have valid playback evidence for these notes. Your notes are still here; use Export take to keep a copy.';return;
  }
  try {
   feedback=saveListeningFeedback(localStorage,record);
   feedbackMessage= snapshot.status==='playing'
    ? 'Partial take saved. Playback continues.'
    : 'Feedback saved.';
  } catch {
   feedbackError='Your browser could not store the feedback. Your notes are still here; use Export take to keep a copy. Check browser storage before trying again.';
  }
 }
 function exportFeedback(record:ListeningFeedback) {
  const url=URL.createObjectURL(new Blob([serializeListeningFeedback(record)],{type:'application/json'}));
  const a=document.createElement('a');a.href=url;a.download=`musicality-feedback-${record.id}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
 onDestroy(()=>{clearRecording();book.dispose();player.dispose();});
</script>

{#snippet cueCard()}
  {#if nextCue && cueBar}
   <aside class="listen-ahead" data-testid="listening-cue" aria-label="Listening cue">
    <small>{cueHeading} · {passName(cueBar.context.chorusIndex)} · Bar {cueBar.context.barInChorus + 1}{nextCue.last > nextCue.first ? `–${cueBar.context.barInChorus + 1 + nextCue.last - nextCue.first}` : ''}</small>
    <strong>{nextCue.note}</strong>
   </aside>
  {/if}
  {#if cues.length}
   <details class="cue-list"><summary>All listening cues ({cues.length})</summary><ul>
    {#each cues as cue}
     {@const at = shownSession?.bars[cue.first - 1]}
     {#if at}<li><small>{passName(at.context.chorusIndex)} · Bar {at.context.barInChorus + 1}</small> {cue.note}</li>{/if}
    {/each}
   </ul></details>
  {/if}
{/snippet}
{#snippet takeNotes()}
  <details class="take-notes" bind:this={notesPanel}><summary>Listening notes & take export <span>+</span></summary><div class="notes-body">
   {#if exchangeGuide}
    <p>Follow the fourth sax note into the piano’s answer, then listen for the bass to catch it when the sax repeats.</p>
    <div class="note-controls">
     <button disabled={busy} onclick={() => play(undefined, exchangeVersion === 'echo' ? 'opening' : 'echo')}>{exchangeVersion === 'echo' ? 'Hear varied endings' : 'Compare exact echo'}</button>
     <button disabled={busy} onclick={() => play(undefined, 'rhythm')}>Change the rhythm</button>
     <button disabled={busy} onclick={() => play(undefined, 'opening', true)}>Record with microphone</button>
    </div>
    <p>For a microphone take, use headphones. Play after the first bar and leave a breath for the band.</p>
    {#if recordingUrl}
     <audio controls use:mixAudio src={recordingUrl} aria-label="Recorded exchange"></audio>
     <a href={recordingUrl} download={'mankunku-blues.' + recordingExtension}>Download recording</a>
    {/if}
    {#if snapshot.status === 'completed' && snapshot.provenance?.engine === 'causal-rolling'}
     <details><summary>Reveal what the band heard</summary>
      {#each snapshot.provenance.motifAnswers ?? [] as answer}
       <p>Bar {answer.motif.sourceBar + 1} · {answer.motif.pitches.map(midiToNoteName).join(' – ')}<br/>
       Bar {answer.responseBar + 1} · {answer.player === 'piano' ? 'Piano' : 'Bass'} · {answer.pitches.map(midiToNoteName).join(' – ')}<br/>
       Attacks on {answer.motif.offsets.map(beat => Math.floor(beat) + 1 + (Number.isInteger(beat) ? '' : ' and')).join(', ')}</p>
      {:else}<p>No four-note answer sounded.</p>{/each}
      {#each snapshot.provenance.passedOpenings ?? [] as pass}
       <p>Bar {pass.bar + 1} · Kept time. {pass.reason}.</p>
      {/each}
     </details>
    {/if}
   {/if}
   <p>Notes stay on this browser. Export a take to share it.</p><div class="note-controls"><input aria-label="Listening note" bind:value={note} maxlength="500" placeholder="What did you hear?" />{#if !detailed && !waltz}<button onclick={mark} disabled={snapshot.barIndex===null || selectedReviewBar!==null}>Mark this bar</button>{/if}</div>{#if marks.length}<ul class="marks">{#each marks as item,index}<li>{#if (detailed || waltz) && !variedGuide && selectListeningReviewBar(item.barIndex,reviewExtent)!==null}<button class="marked-moment" onclick={()=>reviewBar(item.barIndex,true)}>Bar {item.barIndex+1} · {item.note || 'Marked moment'}</button>{:else}Bar {item.barIndex+1} · {item.note || 'Marked moment'}{/if}<input aria-label={`Note for marked moment ${index+1}`} value={item.note} maxlength="500" placeholder="What happened at this moment?" oninput={event=>annotateMark(index,event.currentTarget.value)} /></li>{/each}</ul>{/if}<div class="feedback-controls"><label>Your verdict<select aria-label="Your verdict" bind:value={verdict}><option value="unsure">Not sure yet</option><option value="promising">Promising</option><option value="needs-work">Needs work</option></select></label><button data-testid="listening-save-feedback" onclick={saveFeedback} aria-describedby={feedbackBlockedReason ? "listening-feedback-help" : undefined} disabled={feedbackBlockedReason!==null}>Save feedback</button><button data-testid="listening-export" onclick={exportTake} disabled={!snapshot.generated}>Export take</button></div>{#if feedbackBlockedReason}<p id="listening-feedback-help" data-testid="listening-feedback-help">{feedbackBlockedReason}</p>{/if}</div></details>
  {#if feedbackMessage}<p class="feedback-message" role="status">{feedbackMessage}</p>{/if}{#if feedbackError}<p class="error" role="alert">{feedbackError}</p>{/if}
{/snippet}
{#snippet variationPanel()}
 <section class="variation-panel" aria-label="Snare variation guide">
  <strong>Listen to the breaths in bars 2, 4, 6 and 8.</strong>
  <p>Follow the last sax note each time. Listen for a single snare tap, a delayed double, a breath left open and two spaced taps.</p>
  {#if snapshot.generated}<button class="release-example" disabled={busy} onclick={playNewVariation}>Play new variation</button>{/if}
 </section>
{/snippet}
{#snippet guideMonitor()}
 <div class="guide-monitor" class:live={snapshot.status === 'playing'}>
  <div class="monitor-options" role="group" aria-label="Solo chorus mix">
   {#each Object.keys(GUIDE_MIXES) as name}
    {@const mix = name as GuideMix}
    <button type="button" disabled={snapshot.status === 'loading'} aria-pressed={mix === guideMix}
     onclick={() => selectGuideMix(mix)}>{GUIDE_MIXES[mix]}</button>
   {/each}
  </div>
  {#if snapshot.status === 'playing' && snapshot.barIndex !== null}
   {@const number = snapshot.barIndex + 1}
   {@const cue = cues.find(item => item.last >= number)}
   <span>Bar {number}{#if bandListens && cue} · {cue.first > number ? `Next at ${cue.first} · ` : ''}{cue.note}{/if}</span>
  {:else if detailed || guideMix !== 'mix'}
  <span>{guideMix === 'sax' ? 'Sax during solos. The trio plays both heads.'
   : guideMix === 'band' ? 'The sax is muted in your mix. The band keeps its cues.'
   : 'Switch during the solo to hear each side of the exchange.'}</span>
  {/if}
 </div>
{/snippet}
{#snippet followPanel()}
 <section class="follow-panel" class:live={snapshot.status === 'playing' && !showGuideNotes} aria-label="Soloist-following guide">
  <strong>{keysGuide ? 'Follow the piano in the bar after each sax phrase ends.' : setupGuide ? 'Follow the drummer into each new section.' : 'Follow the piano and bass under the sax solo.'}</strong>
  <div class="follow-controls">
   {@render guideMonitor()}
   <p role="status" data-testid="follow-band">{keysGuide ? (bandListens ? 'This piano answers the sax.' : 'This is the 0.48.0 band. Its piano does not answer the sax.')
   : bandListens ? 'This band follows the sax.' : 'The released band follows the chart without responding to the sax.'}</p>
   <button class="release-example" disabled={busy} onclick={() => { bandListens = !bandListens; void play(); }}>{keysGuide ? (bandListens ? 'Hear the 0.48.0 band' : 'Hear the piano answer')
   : bandListens ? 'Hear the released band' : 'Hear the band that follows'}</button>
   <button class="notes-toggle" aria-expanded={showGuideNotes} aria-controls="follow-notes" onclick={() => showGuideNotes = !showGuideNotes}>Guide details</button>
  </div>
  <div id="follow-notes" class="variation-panel" hidden={!showGuideNotes}>
  {#if keysGuide}
  {#if bandListens}<p>Choose Band only in bar 75 to hear the soft chords in bars 77–81. Return to Full mix for the reply in bar 82.</p>{/if}
  <p>Listen for one or two short piano chords in bars 40, 54, 62, 82 and 89. The top voice echoes the sax’s last note. In bar 40 it moves down from A♭ to G to fit A minor.</p>
  <p>In bars 77–81 the piano plays one soft two-note chord per bar under the sax run. In bar 82 it answers the high E. The 0.48.0 piano rests through the run and comps through the five breaks.</p>
  <p data-testid="keys-answer-live">To try it with your own playing, use headphones and choose <strong>Adapt during one pass</strong> in the <a href="/diagnostics/backing-mixer">advanced listening lab</a>.</p>
  {:else if setupGuide}
  <p>The drummer marks the last bar of every eight, so you can hear each section arrive: bars 8, 16, 24 and so on to 120. The smallest mark is two soft snare taps on beat four. In the heads the form picks the size: taps into bars 9, 17 and 33, a short fill and a crash into bar 25.</p>
  <p>The sax solos from bar 33, and from bar 41 it picks the size. It drives hard into the bridge, so the second half of bar 48 is a half-bar snare fill with a crash on one of bar 49. It fades through the bridge: bar 56 ends with two soft taps, snare then bass drum, and no crash. It stops in bar 61, so bar 64 is two soft taps and the second chorus starts without a crash. In the second chorus it comes back at an even level (taps in bar 72), drives into the bridge and harder into the last A (a fill in bars 80 and 88, a crash on bars 81 and 89), and winds down to two soft taps in bar 96.</p>
  <p>The released band marks every section end too, but it reads only the form, so the mark does not change with the sax. Where the sax drives into bars 49 and 81 it plays the two soft taps and no crash. It plays a snare figure in bar 60 under the last quiet notes. Both bands set up bar 89; the band that follows plays the bigger fill.</p>
  {:else}
  <p>Switch to Band only in bar 26. Hear the trio settle, then lift again from bar 39. Catch the drum fill in bar 48.</p>
  <p>The sax solos from bar 13. At bar 25 it drops to a whisper, and in bar 26 the piano and bass come down with it. At bar 37 it starts to climb. They rise a step a bar, and by bar 39 they have lifted again and stay up into the head at bar 49. The released band reads only the form: it stays at its loudest through bars 27–38 and winds down from bar 40, whatever the sax plays. The drummer follows too, and marks the end of every chorus: a fill in bar 12, two soft taps in bars 24 and 36 under the firm chorus and the whisper, and at the top of the climb a half-bar fill in bar 48 that leads to a crash on the head at bar 49. The released band plays the two soft taps in bars 24 and 48 whatever the sax does, and a three-stroke set-up in bar 36 under the whisper.</p>
  {/if}
  </div>
 </section>
{/snippet}
{#snippet marksPanel()}
 <section class="variation-panel" aria-label="Section fills guide">
  <strong>Follow the drummer's fill at the end of each section.</strong>
  {#if markGuide === 'marks-swing'}
  <p>The fill now grows with the change it leads into. Two soft snare taps on beat four lead into a repeat of the same section: bars 8 and 40. Three taps, starting on the "and" of three, lead into a different section: bars 48, 56 and 80. Four taps across beats three and four lead into the next chorus: bars 32 and 64. Bars 16, 24, 72 and 88 already hold a bigger fill, so nothing is added there.</p>
  <p>The released band plays the two-tap fill at every one of those bars.</p>
  {:else if markGuide === 'marks-bossa'}
  <p>The drummer now plays a short fill at each section end in Bossa. The rim clicks give way and the snare plays the fill: three soft taps into each new section, in bars 8, 16, 24, 44, 52, 60, 80, 88 and 96, and four into each new chorus, in bars 36 and 72.</p>
  <p>The released band plays no fill there in Bossa.</p>
  {:else if markGuide === 'marks-ballad'}
  <p>In a Ballad the fill is a soft snare triplet on beat four. Three taps lead out of the introduction in bar 4. Four taps, starting on the "and" of three, lead into each new chorus in bars 16, 28 and 40.</p>
  <p>The released band plays no fill there in a Ballad.</p>
  {:else}
  <p>In Straight the fills are the Swing ones played as even eighths. Two taps lead from the first half of the tune into the second, in bars 16, 48 and 80. Bars 32 and 64 already hold a bigger fill, so nothing is added there.</p>
  <p>The released band plays no fill at bars 16, 48 and 80 in Straight.</p>
  {/if}
  <p role="status" data-testid="marks-band">{gradedMarks ? 'This band plays the new fills.' : 'This is the released band.'}</p>
  <button class="release-example" data-testid="marks-toggle" disabled={busy} onclick={() => { gradedMarks = !gradedMarks; void play(); }}>{gradedMarks ? 'Hear the released band' : 'Hear the new fills'}</button>
  <p>{#each Object.entries(SECTION_MARK_GUIDES) as [id, guide] (id)}<button class="release-example" data-testid={id} disabled={busy || id === markGuide} onclick={() => loadReleaseExample(id as SectionMarkGuideId)}>{guide.label}</button> {/each}</p>
 </section>
{/snippet}
{#snippet reviewTools()}
  {#if reviewExtent}<section class="decision-review" aria-label="Take decision review"><div class="review-heading"><label for="listening-review">Review scheduled notes without audio</label><span>{selectedReviewBar === null ? reviewValueText : `Pinned · Bar ${selectedReviewBar + 1}`}</span></div><input id="listening-review" data-testid="listening-review" bind:this={reviewSlider} type="range" min="0" max={reviewExtent.lastBarIndex} step="1" value={reviewValue} aria-valuetext={reviewValueText} oninput={event=>reviewBar(Number(event.currentTarget.value))} /></section>{/if}
  <div class="review-actions"><button class="mark-quick" onclick={markMoment} disabled={snapshot.barIndex===null||selectedReviewBar!==null}>Mark this bar</button><span>{marks.length} marked</span><button class="saved-toggle" disabled={!feedbackReady} aria-expanded={showArchive} onclick={()=>showArchive=!showArchive}>Saved feedback <span>{feedback.length}</span> {showArchive?'−':'+'}</button></div>
  {@render takeNotes()}

  {#if showArchive}<section class="feedback-archive" data-testid="listening-feedback-archive" aria-label="Saved listening feedback"><p>Latest 20 summaries on this browser.</p>{#each feedback as item}<article><div class="saved-heading"><strong>{item.tune.title}</strong><span>{item.musicalityRelease ? `Musicality ${item.musicalityRelease.version}` : 'Unversioned'}</span></div><p class="saved-meta">{item.settings.meter ?? '4/4'} · {item.settings.style} · {item.settings.key} · {item.settings.tempo} BPM · {item.settings.mode} · {item.completion==='complete'?'Complete':'Partial'} ({item.reachedBars}/{item.totalBars} bars){item.monitoring?.adjusted ? ' · Mix adjusted while listening' : ''}</p><p class="saved-verdict">{item.verdict==='promising'?'Promising':item.verdict==='needs-work'?'Needs work':'Not sure yet'} <time datetime={item.createdAt}>{new Date(item.createdAt).toLocaleDateString()}</time></p>{#if item.note}<p class="saved-note">{item.note}</p>{/if}{#each item.marks as moment}<p class="saved-note">Bar {moment.barIndex+1} · {moment.note||'Marked moment'}</p>{/each}<button onclick={()=>exportFeedback(item)}>Export feedback</button></article>{:else}<p>No saved feedback yet. Play a take, then save your notes while listening or after stopping.</p>{/each}</section>{/if}
{/snippet}
{#snippet waltzPanel()}
 <section class="waltz" data-testid="listening-waltz">
  <strong id="players-title">Swing · 3/4 · {phrasing ? 'Jazz waltz' : 'Basic trio'}</strong>
  {#if phrasing}
   <div class="waltz-controls">
    <select aria-label="Jazz waltz version" data-testid="waltz-version" bind:value={waltzVersion} onchange={clearTake} disabled={busy}>
     <option value="connected">{WALTZ_CONNECTED.version} · Voice leading</option>
     <option value="comping">{WALTZ_COMPING.version} · Keyboard rhythm</option>
     <option value="walking">{WALTZ_WALKING.version} · Walking bass</option>
     <option value="dialogue">{WALTZ_DIALOGUE.version} · Keys and drums</option>
     <option value="phrased">{WALTZ_PREVIEW.version} · Phrasing</option>
    </select>
   </div>
  {/if}
  <div>
   <label class="head-melody"><input type="checkbox" data-testid="waltz-phrasing" checked={phrasing}
    onchange={e=>{ phrasing=e.currentTarget.checked; if(phrasing) rollingWaltz=true; clearTake(); }} disabled={busy} /> Phrase-aware trio</label>
   <label class="head-melody"><input type="checkbox" data-testid="waltz-rolling" checked={rollingWaltz}
    onchange={e=>{ rollingWaltz=e.currentTarget.checked; if(!rollingWaltz) phrasing=false; clearTake(); }} disabled={busy} /> Rolling playback</label>
  </div>
  {#if !detailed}
   <div class="waltz-controls">
    <label>Tempo<input data-testid="listening-tempo" type="number" min="40" max="240" bind:value={tempo} onchange={clearTake} disabled={busy}/></label>
    <label>Solo choruses<select data-testid="listening-choruses" bind:value={solos} onchange={clearTake} disabled={busy}>{#each [1,2,3,4] as count}<option value={count}>{count}</option>{/each}</select></label>
   </div>
  {/if}
  {#if hasHeads}
   <label class="head-melody"><input type="checkbox" bind:checked={playHeads} onchange={clearTake} disabled={busy} /> Play tenor melody on heads</label>
  {/if}
  {#if shownSession}
   <div class="waltz-location" data-testid="waltz-position" data-bar-index={displayBarIndex ?? ''}>
    {#if !detailed && nextCue}<p data-testid="waltz-cue">Bar {nextCue.first} · {nextCue.note}</p>{/if}
    {#if bar}{passName(bar.context.chorusIndex)} · Bar {bar.barNumber} of {shownSession.bars.length}
    {:else}{snapshot.status === 'loading' ? 'Loading the band…' : shownSession.bars.length + ' bars'}{/if}
    <div class="beat-indicator" aria-hidden="true">
     {#each [0,1,2] as beat}<i class:active={snapshot.status==='playing' && bar && !snapshot.ending && Math.floor(snapshot.elapsedBeats % 3) === beat}></i>{/each}
     <span>{bar?.chordSymbols.join(' · ') ?? (withHeads ? 'Tenor on opening and closing heads' : 'Rhythm section only')}</span>
    </div>
   </div>
  {/if}
  {#if selectedReviewBar !== null}
   <button class="release-example" onclick={follow}>Return to last played bar</button>
  {/if}
  {#if !detailed}{@render reviewTools()}{/if}
 </section>
{/snippet}
{#snippet trialPanel()}
 {#key selectedExample}<DrumSpaceTrial timing={selectedExample === 'rhythm-reply'} {snapshot} {play} stop={() => player.stop()} save={saveTrial} />{/key}
{/snippet}
{#if !detailed || blindTrial || variedGuide || exchangeGuide}
 <ListeningDesk {phraseLabel} preview={previewOption} {shownSession} {tuneId} {shownBookEntries} {changeTune}
  guideLoaded={selectedExample === latestListeningGuide} loadGuide={() => loadReleaseExample(latestListeningGuide)}
  basicPanel={waltz ? waltzPanel : undefined}
  guidePanel={variedGuide ? variationPanel : followGuide ? followPanel : markGuide ? marksPanel : undefined} trialPanel={blindTrial ? trialPanel : undefined}
  play={() => play()} stop={() => player.stop()} {busy} unavailable={!admission.ok ? admission.reason : endingUnavailable ?? tempoUnavailable}
  {snapshot} {displayBarIndex} {cues} {energySeed} decisions={blindTrial ? [] : decisions} style={decisionStyle}
  location={bar ? passName(bar.context.chorusIndex) + ' · bar ' + (bar.context.barInChorus + 1) : ''}
  {keyboardLabel} {sax} {monitorMix} {changeMix} />
 {#if exchangeGuide || followGuide || markGuide || (variedGuide && takeSession)}{@render takeNotes()}{/if}
{:else}
<header class="tune-heading"><div><span class="eyebrow">Musicality <span class="release" data-testid="musicality-release">{releaseLabel} · <span data-testid="musicality-engine-revision" title="Accompaniment engine revision">{release.engineRevision.slice(0, 8)}</span> · Listening review pending</span></span><h1>{shownSession?.tune.title ?? 'Choose a tune'}</h1></div> <label class="tune">Tune<select data-testid="listening-tune" value={tuneId} onchange={(event) => changeTune(event.currentTarget.value)} disabled={busy}>
 {#if previewOption}<optgroup label="Local preview"><option value={previewOption.id}>{previewOption.title}</option></optgroup>{/if}
 <optgroup label="Built-in">{#each LISTENING_TUNES as tune}<option value={tune.id}>{tune.title}</option>{/each}</optgroup><optgroup label="Listening examples">{#each LISTENING_SCENARIOS as entry}<option value={entry.tune.id}>{entry.tune.title}</option>{/each}</optgroup>{#if shownBookEntries.length}<optgroup label="Your tune book">{#each shownBookEntries as tune}<option value={tune.id}>{takeSource?.id===tune.id ? takeSource.title : tune.title}</option>{/each}</optgroup>{/if}</select></label></header>

{#if !admission.ok && !busy}<p data-testid="listening-unavailable" role="status" class="error">{admission.reason}</p>{/if}
{#if endingUnavailable && !busy}<p data-testid="listening-ending-unavailable" role="status" class="error">Hold &amp; release is unavailable: {endingUnavailable}</p>{/if}
{#if snapshot.error}<p role="alert" class="error">{snapshot.error}</p>{/if}
<div class="desk-layout">
 <div class="score-column">
  <section class="score-panel" aria-label="Score and playback">
<section class="setup" aria-label="Listening setup">

 {#if waltz}<label>Style<select disabled data-testid="listening-style"><option value="swing">Swing · 3/4</option></select></label>{:else}
 <label>Style<select data-testid="listening-style" bind:value={style} onchange={changeArrangement} disabled={busy}>{#each styles as item}<option value={item.value}>{item.label}</option>{/each}</select></label>
 {/if}
 <label>Key<select data-testid="listening-key" bind:value={key} onchange={clearTake} disabled={busy}>{#each PITCH_CLASSES as pitch}<option value={pitch}>{pitch.replace('b','♭').replace('#','♯')}</option>{/each}</select></label>
 <label>Tempo<input data-testid="listening-tempo" type="number" min="40" max="240" step="1" bind:value={tempo} onchange={clearTake} disabled={busy} /></label>
 <label>Solo choruses<select data-testid="listening-choruses" bind:value={solos} onchange={clearTake} disabled={busy}>{#each [1,2,3,4] as count}<option value={count} disabled={!!scenario && count > scenario.maxSolos}>{count}</option>{/each}</select></label>
</section>
   {#if followGuide}{@render guideMonitor()}{/if}
   <div class="mobile-cue">{@render cueCard()}</div>
   {#if shownSession}<ListeningScore session={shownSession} barIndex={displayBarIndex} {cues} />{/if}
   <section class="transport" aria-label="Playback">
    {#if busy}<button class="play" data-testid="listening-stop" onclick={()=>player.stop()}>■ Stop</button>{:else}<button class="play" data-testid="listening-play" onclick={() => play()} disabled={!admission.ok||!!endingUnavailable||!!tempoUnavailable}>{snapshot.generated ? '↻ Replay take' : '▶ Listen'}</button>{/if}
    <div class="transport-status" data-testid="listening-position" data-bar-index={displayBarIndex ?? ''} data-start-audio-time={snapshot.startAudioTime ?? ''}><strong data-testid="listening-status" role="status">{snapshot.status === 'loading' ? 'Loading the band…' : snapshot.status === 'playing' ? snapshot.ending ? 'Letting the last chord ring' : 'Playing' : snapshot.status === 'completed' ? 'Take complete' : snapshot.status === 'stopped' ? 'Stopped' : snapshot.status === 'error' ? 'Unable to play' : 'Ready to listen'}</strong><small>{shownSession ? `${shownSession.bars.length} bars` : 'Arrangement unavailable'} · {followGuide ? 'Trio with sax solo' : withHeads ? 'Tenor on opening and closing heads' : 'Rhythm section only'}</small>{#if bar}<small>{position}</small>{/if}</div>
    <span class="tempo-readout">{tempo}<small>BPM</small></span>
   </section>
   {#if shownSession}<div class="form-strip" aria-label="Complete performance">{#each shownSession.phrase.performanceForm.choruses as pass}<div class:current={bar?.context.chorusIndex===pass.index} style:flex-grow={pass.endBarExclusive-pass.startBar}><span>{passName(pass.index)}</span><small>{pass.endBarExclusive-pass.startBar} bars</small></div>{/each}</div>{/if}
  </section>

  <div class="ending-row"><label>Keyboard<select data-testid="listening-keyboard" bind:value={keyboard} onchange={clearTake} disabled={busy}><option value="piano">Piano</option><option value="organ">Organ</option></select></label>{#if endingSupported}<label>Ending<select data-testid="listening-ending" bind:value={ending} onchange={clearTake} disabled={busy}><option value="continue">Keep groove to the end</option><option value="hold-release">Hold &amp; release</option></select></label>{/if}</div>
  {#if !waltz}
   <p class="style-note">{styles.find(s=>s.value===style)?.character} {#if scenario?.description}<span>{scenario.description}</span>{/if}</p>

   <div class="style-note" data-testid="listening-release-focus">
    <h2>Listening guides</h2>
  <p>Section fills by size and style: {#each Object.entries(SECTION_MARK_GUIDES) as [id, guide] (id)}<button class="release-example" onclick={() => loadReleaseExample(id as SectionMarkGuideId)} disabled={busy}>{guide.label} ↗</button> {/each}</p>
  <p><button class="release-example" onclick={() => loadReleaseExample('keys-answer')} disabled={busy}>Fly Me to the Moon · Piano replies to the sax ↗</button> · Fly Me to the Moon with a two-chorus sax solo. Follow the piano in the bar after each sax phrase ends.</p>
  <p><button class="release-example" onclick={() => loadReleaseExample('marks-swing')} disabled={busy}>Section fills across four tunes ↗</button> · Four whole tunes, one in each style. Follow the drummer's fill at the end of each section.</p>
  <p><button class="release-example" onclick={() => loadReleaseExample('soloist-setups')} disabled={busy}>Rhythm Changes · Drums lead into each section ↗</button> · Rhythm Changes with a two-chorus sax solo. Follow the drummer into bars 49, 57, 65, 81, 89 and 97.</p>
  <p><button class="release-example" onclick={() => loadReleaseExample('soloist-follow')} disabled={busy}>Mankunku Blues · Follow the sax dynamics ↗</button> · Mankunku Blues with a three-chorus sax solo. Follow the piano and bass from bar 26 and again from bar 39.</p>
  <p><button class="release-example" onclick={() => loadReleaseExample('fly-snare-variation')} disabled={busy}>Fly Me to the Moon · Snare variations ↗</button></p>
  <p><button class="release-example" onclick={() => loadReleaseExample('rhythm-reply')} disabled={busy}>Rhythm Changes · Snare timing ↗</button></p>
  <p><button class="release-example" onclick={() => loadReleaseExample('blues-drum-space')} disabled={busy}>Mankunku Blues · Snare accents after the sax ↗</button> · Follow the sax run into the snare accents in bar 5.</p>
    <details><summary>Guide details</summary>0.45</details>
  <p><button class="release-example" onclick={() => loadReleaseExample('synthetic-sax')} disabled={busy}>Synthetic sax solo · Follow the written line ↗</button> · Follow the written line in the solo chorus.</p>
    <details><summary>Guide details</summary>0.44</details>
    <p><button class="release-example" data-testid="listening-extended-fill" onclick={() => loadReleaseExample('extended-fill')} disabled={busy}>All the Things You Are · Three hits across four beats ↗</button> · Straight. Tap four with the bass in bar 51. Hear snare–kick–snare spread evenly across bar 52, then catch the bridge on one in bar 53. The fill returns in bar 72 to bring back the head in bar 73.</p>
    <details><summary>Guide details</summary>0.43</details>
    <p><button class="release-example" data-testid="listening-ride-form" onclick={() => loadReleaseExample('ride-form')} disabled={busy}>All the Things You Are · Ride at the bridge ↗</button> · Listen to the closed hat on Cmaj7 in head bar 7. It carries through bar 9. The ride opens up at the bridge in bar 17 and the hat returns in bar 25.</p>
    <details><summary>Guide details</summary>0.42 · S17.1 and S19/D20</details>
    <p><button class="release-example" data-testid="listening-three-over-four" onclick={() => loadReleaseExample('three-over-four')} disabled={busy}>Fly Me to the Moon · Three ride strokes over four beats ↗</button> · Tap four with the walking bass. In solo bars 18–19 and 26–27, count three even ride strokes per bar. The cymbal returns to four in bars 20 and 28.</p>
    <details><summary>Guide details</summary>0.41 · S18/D10</details>
    <p><button class="release-example" data-testid="listening-drum-echo" onclick={() => loadReleaseExample('drum-echo')} disabled={busy}>Fly Me to the Moon · Keyboard echoes the drums ↗</button> · In solo bar 24, tap with the snare on the “and” of one and the kick on the “and” of three. Keep tapping in bar 25. The keyboard plays Dm7 on those same two offbeats.</p>
    <details><summary>Guide details</summary>0.40 · S3 and S10/P55</details>
    <p><button class="release-example" data-testid="listening-drum-echo-standard" onclick={() => loadReleaseExample('drum-echo-standard')} disabled={busy}>All the Things You Are · Keyboard echoes the snare ↗</button> · In solo bar 6 the snare plays on one and the “and” of two. In solo bar 7 the keyboard repeats the rhythm on Cmaj7.</p>
    <p><button class="release-example" data-testid="listening-ballad-outline" onclick={() => loadReleaseExample('ballad-outline')} disabled={busy}>Fly Me to the Moon · Rising and falling bass ↗</button> · Count “one, three, four” with the bass. Over G7 the line rises in head-in bar 10 and falls in bar 19. The rising line returns in head-out bar 30.</p>
    <details><summary>Guide details</summary>0.39 · S12/B3 and S13/B15, B27</details>
    <p><button class="release-example" data-testid="listening-rim-backbeat" onclick={() => loadReleaseExample('rim-backbeat')} disabled={busy}>Rhythm Changes · Cross-stick on two and four ↗</button> · Clap on two and four. In Solo 1 bars 10–12 the drummer puts a dry cross-stick under each clap. The ride keeps going when the pair drops out in bar 13. Listen for it again in solo bar 26.</p>
    <details><summary>Guide details</summary>0.38 · S20/D31–32</details>
    <p><button class="release-example" data-testid="listening-bossa-long-short" onclick={() => loadReleaseExample('bossa-long-short')} disabled={busy}>All the Things You Are · Follow the top piano note ↗</button> · Follow the top piano note from A♭3 to A3 in bars 13–14. In the returning head, hear B♭3 move down to A3 in performed bars 85–86.</p>
    <details><summary>Guide details</summary>0.37.1 · S8/P31 and P36</details>
    <p>All the Things You Are · Hold the chord on two, clip the “and” of three. Hear the keyboard do this in head-in bars 3, 11 and 25, then again in head-out bar 11 (performed bar 83).</p>
    <details><summary>Guide details</summary>0.37 · S6/P14</details>
    <p><button class="release-example" data-testid="listening-common-bass-pedal" onclick={() => loadReleaseExample('common-bass-pedal')} disabled={busy}>Rhythm Changes · Held bass under changing chords ↗</button> · Sing the first bass note through beat three. In head-in bar 5 the bass repeats F while the keyboard moves E♭ down to D for B♭7. In head-out bar 27 it repeats D under Dm7 and G7.</p>
    <details><summary>Guide details</summary>0.36 · S12/B12 and S14/B45</details>
    <p><button class="release-example" data-testid="listening-quarter-pedal" onclick={() => loadReleaseExample('quarter-pedal')} disabled={busy}>Mankunku Blues · Foot hi-hat on every beat ↗</button> · Listen for the dry foot hi-hat on all four beats in head-in bars 6–7. The ride rings again in bar 8. Hear the same contrast in head-out bars 2–4.</p>
    <details><summary>Guide details</summary>0.35 · S19/D18 and D20</details>
    <p><button class="release-example" data-testid="listening-dotted-quarter" onclick={() => loadReleaseExample('dotted-quarter')} disabled={busy}>Fly Me to the Moon · Chords three eighth notes apart ↗</button> · Tap four with the band. In Solo 1 bars 19–20 and 22–23 the keyboard plays four chords three eighth notes apart. Listen for the rhythm to cross the bar line.</p>
    <details><summary>Guide details</summary>0.34 · S6/P8</details>
    <p><button class="release-example" data-testid="listening-eighth-anticipation" onclick={() => loadReleaseExample('eighth-anticipation')} disabled={busy}>All the Things You Are · Bass on the offbeat ↗</button> · The bass often plays on the “and” of four. Listen for it to reach the next chord early and repeat its root on one. Try head-in bar 22 first (E–E), then bar 18 (G–G).</p>
    <details><summary>Guide details</summary>0.33 · S12/B7</details>
    <p><button class="release-example" data-testid="listening-quarter-anticipation" onclick={() => loadReleaseExample('quarter-anticipation')} disabled={busy}>Fly Me to the Moon · Bass on one and three ↗</button> · Count one and three with the upright. In head-in bar 3 it adds a low C on four, then plays C again when the chart reaches Cmaj7. Listen for A in head-in bar 23 and D in head-out bar 28 (performed bar 92). S12/B6.</p>
    <details><summary>Guide details</summary>0.32</details>
    <p><button class="release-example" data-testid="listening-ride-triplet" onclick={() => loadReleaseExample('ride-triplet')} disabled={busy}>Mankunku Blues · Ride triplets ↗</button> · Tap four with the bass. In Solo 1 bar 2 and Solo 2 bar 3 (performed bars 18 and 31), the ride plays three even strokes across beats one and two. Listen for the ride and bass coming back together on three. S18/D9 · S48 phase 6.</p>
    <details><summary>Guide details</summary>0.31</details>
    <p><button class="release-example" data-testid="listening-bossa-handoff" onclick={() => loadReleaseExample('bossa-handoff')} disabled={busy}>Mankunku Blues · Bossa bass handoff ↗</button> · Solo 1, bars 2–5. Sing the bass B♭–F–C–C. The keyboard answers G–F–D–D, landing on the “and” of two. The clave keeps going underneath.</p>
    <details><summary>Guide details</summary>0.30</details>
    <p><button class="release-example" data-testid="listening-ballad-handoff" onclick={() => loadReleaseExample('ballad-handoff')} disabled={busy}>Mankunku Blues · Ballad keyboard handoff ↗</button> · Solo 2, bars 4–9. Follow the keyboard up, down, up, down. On beat three of bar 7 the bass takes over, one note every two beats. Both examples use S3, S38, S39 and B31–32.</p>
    <details><summary>Guide details</summary>0.30</details>
    <p><button class="release-example" data-testid="listening-keyboard-handoff" onclick={() => loadReleaseExample('keyboard-handoff')} disabled={busy}>Mankunku Blues · Bass call and keyboard answer ↗</button> · In Solo 1, hear the bass pick up on beat four of bar 1 and walk E–F–E♭–D–E. Follow the keyboard’s top notes in bars 3–5: A–B♭–A–A♭–B♭.</p>
    <details><summary>Guide details</summary>0.29 · S3, S38, S39, B31–32</details>
    <p><button class="release-example" data-testid="listening-melodic-handoff" onclick={() => loadReleaseExample('melodic-handoff')} disabled={busy}>Mankunku Blues · Melodic handoff ↗</button> · In Solo 2, follow the keyboard’s highest notes from beat four of bar 6 through bar 8. Sing “down, same, up.” In bar 9 the upright answers in four quarters, G–D–D–F.</p>
    <details><summary>Guide details</summary>0.28 · S3, S38, S39, B31–32</details>
    <p><button class="release-example" data-testid="listening-displaced-answer" onclick={() => loadReleaseExample('displaced-answer')} disabled={busy}>Mankunku Blues · Swing call and answer ↗</button> · {#if keyboard === 'organ'}
      In Solo 1 bar 7, tap the organ on the swung offbeats of two and three. In bar 9 the snare answers on the offbeats of three and four.
     {:else}
      In Solo 1 bar 7, tap the piano on one and the swung and of two. In bar 9 the snare answers on two and the and of three.
     {/if}
     Keep counting through bar 8. The second note carries the accent.</p>
    <details><summary>Guide details</summary>0.27 · S3, S38, S39</details>
    <p><button class="release-example" data-testid="listening-rhythm-memory" onclick={() => loadReleaseExample('rhythm-memory')} disabled={busy}>Mankunku Blues · Rhythmic answers ↗</button> · In Solo 2 listen for the ride on beats two and three of bar 3, the bass on two and four of bar 5, and the keyboard on the offbeats of bar 11. The musician cards identify the earlier player and bar.</p>
    <details><summary>Guide details</summary>0.26 · S3, S38, S39</details>
    <p><button class="release-example" data-testid="listening-ballad-third" onclick={() => loadReleaseExample('ballad-solo')} disabled={busy}>Mankunku Blues · Rim click and keyboard reply ↗</button> · Solo 1, bars 5–6. Hear the upright rise to the third with a soft rim click on beat three, then the short keyboard answer on four. Listen again in Solo 2, bar 2.</p>
    <details><summary>Guide details</summary>0.25</details>
    <p><button class="release-example" data-testid="listening-broken-two" onclick={() => loadReleaseExample('straight')} disabled={busy}>Mankunku Blues · Kick and chord accents ↗</button> · Head in, bars 6–7 of 16 (Blues bars 2–3). Count the light kick on one and three, chords on two and four, and the extra bass pluck on four. Compare Solo 1, then Head out, bars 6–7.</p>
    <details><summary>Guide details</summary>0.24</details>
    <p><button class="release-example" data-testid="listening-swing-bridge" onclick={() => loadReleaseExample('swing')} disabled={busy}>Rhythm Changes · Swing bridge ↗</button> · Solo bars 19, 21 and 23. Listen for bass and keys on one and the swung and of two, with a bell on the second attack.</p>
    <details><summary>Guide details</summary>0.23</details>
    <p><button class="release-example" data-testid="listening-ballad-example" onclick={() => loadReleaseExample('ballad')} disabled={busy}>Mankunku Blues · Keyboard on beat three ↗</button> · Head out, bars 7–8. Listen for the keyboard taking beat three over one long bass note, with ride on one and three.</p>
    <p><button class="release-example" data-testid="listening-release-example" onclick={() => loadReleaseExample('bossa-nova')} disabled={busy}>Mankunku Blues · Bossa pickup and answer ↗</button> · Bossa pickup and answer. In Solo 2, bars 6 and 9, follow the high bass pickup into the keyboard reply.</p>
   </div>
  {/if}
  {@render reviewTools()}
  <p class="book-note">{#if library.error}{library.error} {:else if unreadableBookEntries}Some saved charts are unreadable. {:else if libraryLoaded && !bookEntries.length}Add a saved chart to listen beyond the built-in tunes. {/if}<a href="/tunes">Open Tunes ↗</a></p>
 </div>
 <section class="players" aria-labelledby="players-title">
  <div class="desktop-cue">{@render cueCard()}</div>
  {#if waltz}
   {@render waltzPanel()}
  {:else}
  <div class="intention"><div class="intention-heading"><span class="eyebrow" id="players-title">Rhythm section</span>{#if selectedReviewBar!==null}<button data-testid="listening-follow" onclick={follow}>Follow music ↗</button>{:else}<button data-testid="listening-pin" onclick={pin} disabled={snapshot.barIndex===null||!busy}>Pin this bar</button>{/if}</div>{#if performanceArc}<p class="performance-arc" data-testid="listening-performance-arc" data-bar-index={displayBarIndex} data-phase={performanceArc.phase}><span class="arc-label">Planned arc · </span>{performanceArc.label}</p>{/if}{#if shownSession}<ListeningArc seed={snapshot.params?.performanceEnergySeed ?? energySeed} form={shownSession.phrase.performanceForm} orchestration={snapshot.params?.orchestration ?? mode} barIndex={displayBarIndex} reviewing={selectedReviewBar !== null} />{/if}<div class="beat-indicator" aria-hidden="true">{#each [0,1,2,3] as beat}<i class:active={snapshot.status==='playing'&&selectedReviewBar===null&&!snapshot.ending&&Math.floor(snapshot.elapsedBeats%4)===beat}></i>{/each}{#if selectedReviewBar===null && snapshot.status==='playing'}<span>Current sounding bar</span>{/if}</div></div>
  <div class="energy-choice"><button onclick={newEnergyArc} disabled={busy} data-testid="listening-new-arc">New energy arc ↗</button><small>Clears the current take and notes.</small></div>
  {#if phraseLabel}<p class="style-note" data-testid="phrase-context">{phraseLabel}</p>{/if}
  <div class="musicians">{#each ['bass','piano','drums'] as name,i}{@const decision=decisions.find(d=>d.instrument===name)}<article class={name} data-testid={`musician-${name}`} data-bar-index={displayBarIndex ?? ''}><div class="player-title"><h3><span aria-hidden="true">{['♩','▥','◌'][i]}</span>{name==='bass'?'Bass':name==='piano'?keyboardLabel:'Drums'}</h3>{#if decision}<small>{decision.role}</small>{/if}</div>{#if decision?.action}<h4>{decision.action}</h4>{/if}{#if decision?.detail}<p>{decision.detail}</p>{/if}{#if decision}<details class="evidence"><summary>{decision.eventCount} scheduled {decision.eventCount===1?'event':'events'} · Why this choice</summary><ul>{#each decision.evidence as evidence}<li>{evidence}</li>{/each}</ul></details>{/if}</article>{/each}</div>
  {/if}
  <ListeningMixer {keyboardLabel} {sax} mix={monitorMix} onchange={changeMix} disabled={snapshot.status === 'loading'} signal={snapshot.outputSignal} playing={snapshot.status==='playing'} dark compact />

 </section>
</div>
<footer><a href="/docs/architecture/musicality">Architecture & roadmap ↗</a></footer>

{/if}

<style>
 .waltz { display:grid; gap:12px; color:#eee9df; font:14px/1.45 system-ui,sans-serif; min-width:0; }
 .waltz strong { color:#dfbd7d; }
 .waltz p { margin:0; color:#bbc6d5; }
 .waltz .head-melody { display:flex; align-items:center; gap:8px; min-height:32px; font:13px/1.4 system-ui,sans-serif; letter-spacing:normal; text-transform:none; color:#d5dfe7; cursor:pointer; }
 .head-melody input { width:16px; height:16px; accent-color:#d9b67e; }
 .waltz-controls { display:flex; gap:12px; flex-wrap:wrap; }
 .waltz-controls label { display:grid; gap:4px; color:#bdc9da; font-size:12px; }
 .waltz-controls input,.waltz-controls select { border:1px solid #46566b; background:#101c2b; border-radius:5px; padding:6px; color:inherit; font-size:14px; }
 .waltz-location { border-block:1px solid #354453; padding:10px 0; font-variant-numeric:tabular-nums; }
 .follow-panel { margin-bottom:12px; border-block:1px solid #354453; }
 .follow-controls { display:flex; flex-wrap:wrap; align-items:center; gap:4px 16px; font:13px/1.4 system-ui,sans-serif; }
 .follow-controls p { margin:0; color:#d5dfe7; }
 .follow-controls > button { min-height:36px; cursor:pointer; margin:0; }
 .follow-controls .notes-toggle { margin-left:auto; color:#d5ad6c; }
 .notes-toggle::after { content:'▾'; margin-left:6px; }
 .notes-toggle[aria-expanded=true]::after { content:'▴'; }
 .follow-panel .variation-panel { max-width:82ch; font:14px/1.55 system-ui,sans-serif; }
 @media(max-width:760px) {
  .follow-controls { gap:0 12px; }
  .follow-controls p { width:100%; }
 }
 .guide-monitor { display:flex; flex-wrap:wrap; align-items:center; gap:6px 14px; padding:8px 0; color:#c1ccd6; font:13px/1.4 system-ui,sans-serif; }
 .follow-panel.live, .guide-monitor.live { position:sticky; top:0; z-index:5; background:var(--color-bg); font-variant-numeric:tabular-nums; }
 .monitor-options { display:flex; padding:3px; background:#0b1521; border:1px solid #465768; border-radius:7px; }
 .monitor-options button { min-height:34px; border:0; padding:5px 12px; color:#d6e0e9; background:transparent; border-radius:4px; cursor:pointer; font:600 13px/1.3 system-ui,sans-serif; }
 .monitor-options button[aria-pressed=true] { color:#142130; background:#d9b67e; }
 .monitor-options button:focus-visible { outline:2px solid white; outline-offset:1px; }
 .monitor-options button:disabled { opacity:.6; cursor:default; }
 @media (max-width: 430px) { .monitor-options button { padding-inline:8px; } }
 .variation-panel { margin-bottom: 16px; padding: 8px 14px; border-left: 3px solid var(--color-brass); background: var(--color-bg-secondary); }
 .variation-panel p { margin: 4px 0; }

 .cue-list { margin: 0 0 .8rem; font-size: .77rem; color: #e5e5df; }
 .cue-list summary { cursor: pointer; color: #d5ad6c; }
 .cue-list ul { padding-left: 1.1rem; }
 .cue-list li { padding: .2rem 0; }
 .cue-list small { color: #acbac7; }
 .mobile-cue { display: none; }
 @media(max-width:800px) { .mobile-cue { display: block; } .desktop-cue { display: none; } }
 .listen-ahead { margin-bottom: .85rem; padding: .65rem .85rem; border-left: 3px solid #e2bd77; background: #26303a; color: #f5edde; }
 .listen-ahead small { display: block; margin-bottom: .2rem; font-size: .7rem; color: #e2bd77; }
 .listen-ahead strong { font-size: .95rem; }

 .release-example{color:#d5ad6c;text-decoration:underline;text-underline-offset:3px;margin-left:.35rem}.release-example:disabled{opacity:.5}
 .energy-choice{margin-bottom:1rem}.energy-choice button{font-size:.68rem;color:#d5ad6c;padding:.3rem 0}.energy-choice small{display:block;font-size:.6rem;line-height:1.6;color:#9aaabc;margin-top:.35rem}
 .tune-heading .tune{width:220px;flex-shrink:0}.ending-row{display:flex;justify-content:flex-end;margin-top:.6rem;gap:1rem;flex-wrap:wrap}.ending-row label{display:flex;align-items:center;gap:.5rem}.ending-row select{width:auto;margin-top:0;padding:.35rem .5rem;font-size:.65rem}.review-actions{display:flex;align-items:center;gap:.7rem;border-block:1px solid #46566b;padding:.5rem 0;margin-top:1rem}.review-actions>span{font-size:.62rem;color:#91a1b4}.review-actions .saved-toggle{margin-left:auto;padding:.4rem 0}.mark-quick{border:1px solid #7d7566;padding:.5rem .7rem;border-radius:3px;color:#e0c69e;font-size:.7rem}.tune-heading{display:flex;justify-content:space-between;align-items:end;gap:1rem;margin:1.8rem 0 1.5rem}.eyebrow{font-size:.6rem;letter-spacing:.12em;color:#d5ad6c;text-transform:uppercase}.tune-heading h1{font:400 clamp(1.7rem,3vw,2.1rem)/1.3 var(--font-display);letter-spacing:-.035em;margin:.5rem 0 0}.tune-meta{color:#9aaabc;font-size:.72rem;display:flex;gap:.8rem;align-items:center;flex-wrap:wrap;justify-content:flex-end}.release{border-left:1px solid #46566b;padding-left:.7rem;margin-left:.7rem;font-size:.55rem;color:#9aaabc;letter-spacing:0;text-transform:none;white-space:nowrap}
 .setup{display:grid;grid-template-columns:1.25fr 1fr 1fr 1fr;gap:1.1rem;padding:0 0 .8rem}label{font-size:.6rem;letter-spacing:.07em;text-transform:uppercase;color:#a3b1c2}select{color-scheme:dark}select,input{width:100%;margin-top:.4rem;padding:.4rem 0;background:transparent;color:#e8edf2;border:0;border:1px solid #46566b;background:#172334;padding:.5rem .6rem;font:inherit;font-size:.8rem;letter-spacing:normal;text-transform:none;border-radius:3px}option{background:#1d293a;color:#f3eee5}button{cursor:pointer}button:disabled,select:disabled,input:disabled{opacity:.5;cursor:default}
 .desk-layout{display:grid;grid-template-columns:minmax(0,1fr) 350px;gap:32px;align-items:start}.score-column,.players{min-width:0}.score-panel{padding:18px 18px 0;background:#1d293a;border:1px solid #46566b;border-radius:6px;overflow:hidden}.transport{display:flex;align-items:center;gap:1rem;padding:15px 0}.play{background:#d5ad6c;color:#121d2b;padding:.75rem 1.25rem;border-radius:3px;min-width:104px;font-size:.8rem;font-weight:600}.transport-status{font-size:.75rem;color:#cad4df;min-width:0}.transport-status strong{font-weight:500}.transport-status small{display:block;font-size:.65rem;color:#9aaabc;margin-top:.3rem}.tempo-readout{margin-left:auto;font-size:1.2rem;font-variant-numeric:tabular-nums;white-space:nowrap}.tempo-readout small{font-size:.55rem;margin-left:.35rem;color:#9aaabc}.form-strip{display:flex;gap:3px;padding-bottom:15px}.form-strip>div{min-width:0;border-top:2px solid #52617577;padding:.6rem .15rem 0;color:#91a1b4;flex-basis:0}.form-strip>div.current{border-color:#d5ad6c;color:#d5ad6c}.form-strip span{font-size:.65rem;display:block}.form-strip small{display:block;font-size:.55rem;margin-top:.2rem}
 .text-button{margin-left:auto;font-size:.72rem;color:#d5ad6c;padding:.5rem 0}.style-note{font-size:.65rem;line-height:1.7;color:#9aaabc}.style-note span{color:#c6d1dd}.intention{padding:0 0 1.2rem}.intention-heading{display:flex;align-items:center;justify-content:space-between;gap:.5rem}.intention-heading button{font-size:.65rem;color:#d5ad6c}.intention-heading>.eyebrow{font-size:.5rem;color:#95a6bb}.arc-label{color:#95a6bb;font-size:.65rem}.intention p{font-size:.8rem;line-height:1.7;color:#dbe0e5;margin:.4rem 0 .75rem}.beat-indicator{display:flex;gap:5px;align-items:center}.beat-indicator i{width:18px;height:3px;background:#44556a;border-radius:2px}.beat-indicator i.active{background:#d5ad6c}.beat-indicator span{font-size:.55rem;color:#91a1b4;margin-left:7px}.musicians{border:1px solid #52617588;border-radius:6px;overflow:hidden;background:linear-gradient(120deg,#233041,#1b2839)}.musicians article{padding:18px;--voice:#9eb8d1}.musicians article+article{border-top:1px solid #52617577}.musicians article.piano{--voice:#d5ad6c}.musicians article.drums{--voice:#9dc2b1}.player-title{display:flex;justify-content:space-between;align-items:center;gap:.5rem}.player-title h3{font-size:.75rem;font-weight:500;color:var(--voice);display:flex;align-items:center;gap:.5rem}.player-title h3 span{font-size:1rem}.player-title small{font-size:.58rem;color:#91a2b6}.musicians h4{font:400 1.3rem/1.28 var(--font-display);letter-spacing:-.02em;margin:.8rem 0 .6rem}.musicians p{font-size:.74rem;line-height:1.8;color:#c0cad6}.evidence{margin-top:.9rem}.evidence summary{font-size:.6rem;color:#abb9c9;cursor:pointer;line-height:1.7}.evidence ul{padding-left:1rem;color:#acbdcd;font-size:.65rem;line-height:1.8;margin-top:.6rem;overflow-wrap:anywhere}.waiting,
 .take-notes{border-bottom:1px solid #46566b;margin-top:0}.take-notes>summary{padding:.95rem 0;cursor:pointer;font-size:.75rem;color:#d7dfe8;list-style:none;display:flex;justify-content:space-between}.notes-body{padding-bottom:1rem}.notes-body>p,.feedback-archive>p{font-size:.7rem;line-height:1.7;color:#a3b1c2}.note-controls{display:flex;gap:.7rem;align-items:center;margin-top:.6rem}.note-controls input{flex:1;min-width:0}.note-controls button,.feedback-controls button,.feedback-archive button{border:1px solid #526175;padding:.6rem .75rem;border-radius:3px;color:#d5ad6c;font-size:.68rem}.feedback-controls{display:flex;gap:.7rem;align-items:end;flex-wrap:wrap;margin-top:.9rem}.feedback-controls label{margin-right:auto}.marks{font-size:.7rem;color:#c0cad6;line-height:1.8;padding:.8rem 0 0}.marks li{padding:.5rem 0}.marks input{font-size:.7rem}.marked-moment{text-align:left;color:#d5ad6c}.decision-review{margin-top:1rem;padding:1rem 0;border-top:1px solid #46566b}.review-heading{display:flex;gap:1rem;justify-content:space-between;align-items:center}.review-heading>span{font-size:.65rem;color:#c0cad6}.decision-review input{accent-color:#d5ad6c;margin:.6rem 0;cursor:pointer}.decision-review p{font-size:.6rem;color:#91a1b4}.saved-toggle{display:flex;gap:.6rem;align-items:center;padding:.9rem 0;font-size:.7rem;color:#a3b1c2}.saved-toggle span{font-size:.6rem;border:1px solid #46566b;border-radius:3px;padding:0 .3rem}.feedback-message{color:#a8c7b5;font-size:.7rem;margin-top:.75rem}.feedback-archive{border:1px solid #46566b;border-radius:4px;padding:1rem}.feedback-archive article{padding:1rem 0;border-top:1px solid #46566b}.saved-heading{display:flex;justify-content:space-between;gap:.8rem;font-size:.75rem;flex-wrap:wrap}.saved-heading span{font-size:.6rem;color:#d5ad6c}.saved-meta,.saved-verdict,.saved-note{font-size:.67rem;color:#a3b1c2;line-height:1.8;margin:.4rem 0;overflow-wrap:anywhere}.saved-verdict{color:#d5ad6c}.saved-verdict time{color:#91a1b4;margin-left:.6rem}.saved-note{color:#dbe0e5}.feedback-archive button{margin-top:.5rem}.book-note{font-size:.62rem;color:#91a1b4;line-height:1.8;margin-top:.7rem}.book-note a{color:#d5ad6c;margin-left:.5rem}.error{color:#edb4a5;font-size:.75rem;line-height:1.7;margin:1rem 0}footer{border-top:1px solid #52617555;margin-top:1.7rem;padding-top:1rem;display:flex;justify-content:space-between;gap:1rem;font-size:.6rem;color:#91a1b4}button:focus-visible,a:focus-visible,summary:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid #d5ad6c;outline-offset:4px}
 @media(min-width:1500px){.desk-layout{grid-template-columns:minmax(0,1fr) 380px}.musicians article{padding:20px}.musicians h4{font-size:1.4rem}}
 @media(max-width:1100px){.desk-layout{grid-template-columns:minmax(0,1fr) 310px;gap:24px}.setup{gap:.7rem}.tune-heading h1{font-size:1.8rem}}
 @media(max-width:800px){.tune-heading .tune{width:100%}.desk-layout{grid-template-columns:1fr;gap:28px}.tune-heading{display:block}.tune-meta{justify-content:flex-start;margin-top:.8rem}.setup{grid-template-columns:repeat(2,minmax(0,1fr));gap:.8rem}.tune-heading .tune{display:block;margin-top:1rem;width:100%}.setup label{font-size:.5rem}.setup select,.setup input{font-size:.72rem}.score-panel{padding:12px 12px 0}.transport{gap:.6rem}.transport-status small{font-size:.58rem}.play{padding:.7rem .8rem;min-width:90px}.form-strip span{font-size:.6rem}.form-strip small{font-size:.5rem}.musicians article{padding:20px}.text-button{margin-left:auto}.note-controls{flex-wrap:wrap}.note-controls input{flex-basis:100%}.review-heading{flex-wrap:wrap;gap:.4rem}footer{line-height:1.6}.book-note{margin-top:1rem}}
</style>
