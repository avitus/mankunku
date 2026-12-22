import type { WaltzVoicing } from '$lib/audio/backing-waltz-voicing';
import type { WaltzComp } from '$lib/audio/backing-waltz-comping';
import type { WaltzWalk } from '$lib/audio/backing-waltz-bass';
import type { WaltzSpace } from '$lib/audio/backing-waltz-space';

// Performed bar numbers are one-based, including the Blues head's four-bar intro.
// Keep cues attached to the loaded recipe. A fresh arc can choose different notes.
function cue(first: number, note: string, last = first) { return { first, last, note }; }
export type ListeningCue = ReturnType<typeof cue>;

/** Mark the opening pickup, sustained direction and turnarounds. These
 * numbers follow the performed score, even with multiple solo choruses. */
function walkingCues(bars: readonly import('./listening-tunes').ListeningTuneBar[],
 walks: readonly (WaltzWalk | undefined)[]): ListeningCue[] {
 const marks = new Map<number,string>();
 /** 1 or -1 when a walk's three notes and its target all move the same way, else 0, as for a bar with no walk. */
 const direction = (walk?: WaltzWalk): number => {
  if (!walk) return 0;
  const [a,b,c] = walk.notes;
  const sign = Math.sign(b-a);
  return Math.sign(c-b)===sign && Math.sign(walk.target-c)===sign ? sign : 0;
 };
 let firstInHead = true;
 for (const {context,barNumber:n} of bars) {
  if (context.isChorusFirstBar) firstInHead = true;
  const walk = walks[n-1];
  if (!walk) continue;
  const dir = direction(walk);
  if (context.isChorusFinalBar) {
   marks.set(n,walk.enclosure ? 'Enclose' : walk.notes[2]<walk.target ? 'Step up' : 'Step down');
   marks.set(n+1,'Bass lands');
  } else if (dir && dir===direction(walks[n]) && !marks.has(n)) {
   marks.set(n,dir>0 ? 'Bass climbs' : 'Bass descends');
   marks.set(n+1,dir>0 ? 'Still rising' : 'Still falling');
   marks.set(n+2,'Bass lands');
  } else if (firstInHead && context.role==='head' && !marks.has(n)) {
   marks.set(n,walk.notes[2]<walk.target ? 'Step up' : 'Step down');
   marks.set(n+1,'Bass lands');
  }
  firstInHead = false;
 }
 return Array.from(marks,([n,note])=>cue(n,note));
}

/** S8 P31/P36. Only mark unambiguous full bars. Show the clearest line in
 * each performed pass, so the return need not repeat the opening markers. */
export function voicingCues(bars: readonly Pick<import('./listening-tunes').ListeningTuneBar,'context'|'barNumber'>[],
 plan: readonly WaltzVoicing[][]): ListeningCue[] {
 const markers:ListeningCue[]=[];
 let best:ListeningCue[]=[], score=0;
 for(const {context,barNumber} of bars){
  const line:ListeningCue[]=[];
  let direction=0, steps=0;
  let prior:readonly number[]|undefined;
  const start=barNumber-1;
  const length=Math.min(5,context.barsInSection-context.barInSection);
  for(let i=start;i<start+length;i++){
   const spans=plan[i];
   if(spans?.length!==1 || spans[0].start!==i*3 || spans[0].end!==(i+1)*3) break;
   const notes=spans[0].notes;
   const delta=prior ? notes[2]-prior[2] : 0;
   if(Math.abs(delta)>2 || (direction && delta*direction<0)) break;
   if(prior?.every((n,k)=>n===notes[k])) break;
   if(delta){ direction=Math.sign(delta); steps++; }
   line.push(cue(i+1,!prior ? 'Top note' : delta===0 ? 'Same top' : delta>0 ? 'Step up' : 'Step down'));
   prior=notes;
   if(line.length<3) continue;
   const rank=line.length + (context.chorusIndex===0 && !steps ? 5 : steps);
   if(rank>score){ score=rank; best=line.slice(); }
  }
  if(context.isChorusFinalBar){
   markers.push(...best);
   best=[]; score=0;
  }
 }
 return markers;
}

/** S48 landmarks follow the performed form, including repeated sections. */
export function waltzCues(bars: readonly import('./listening-tunes').ListeningTuneBar[], phrased: boolean,
 space?: readonly (WaltzSpace | undefined)[], walks?: readonly (WaltzWalk | undefined)[],
 comping?: readonly (WaltzComp | undefined)[]): ListeningCue[] {
 if (comping) return bars.flatMap(({barNumber:n})=>{
  const pattern=comping[n-1];
  return pattern ? [cue(n,pattern==='late' ? 'Keys & of 2' : 'Keys &1, 3')] : [];
 });
 if (walks) return walkingCues(bars,walks);
 const result:ListeningCue[]=[];
 const labels={keys:'Keys answer',rim:'Rim answers',snare:'Snare replies',open:'Let it ring'};
 for (const {context:c,barNumber:n} of bars) {
  const choice=space?.[n-1];
  if (space) {
   // Keep the chart focused on this comparison. Busy bars are intentionally quiet.
   if (choice && choice.silence.reason!=='busy-line') result.push(cue(n,labels[choice.turn]));
   else if (space[n]?.turn==='snare') result.push(cue(n,'Keys lead'));
   continue;
  }
  if (c.isFinalBar) result.push(cue(n,'Final bar'));
  else if (c.isChorusFirstBar) {
   const entry=c.role==='solo' ? 'Solo begins' : c.chorusIndex ? 'Head returns' : 'Opening head';
   result.push(cue(n,phrased && c.role==='head' && c.chorusIndex ? 'Cymbal on one' : entry));
  } else if (c.isSectionFinalBar && (c.barsInSection>=4 || c.isChorusFinalBar)) {
   result.push(cue(n,!phrased ? 'End of phrase' : c.isChorusFinalBar || c.role==='solo' ? 'Snare on three' : 'Two rim taps'));
  } else if (c.isSectionFirstBar && c.barsInSection>=4) result.push(cue(n,'New section'));
 }
 return result;
}
export const listeningGuides = {
 // The piano answers the sax in the bar after a phrase ends, and stays light under the one busy line.
 'keys-answer': [cue(39, 'Sax ends on A♭'), cue(40, 'Piano answers'), cue(53, 'Sax ends on A'), cue(54, 'Piano answers'), cue(61, 'Sax ends on D'), cue(62, 'Piano answers'),
  cue(75, 'Hear the trio'), cue(76, 'Sax run begins'), cue(77, 'One soft chord', 80), cue(81, 'Sax ends on E'), cue(82, 'Piano answers'), cue(88, 'Sax ends on C'), cue(89, 'Piano answers')],
 // The graded section fills (`sectionMarks: 'graded'`), one guide per style. The fill grows with the change it leads into; a bar that already holds a bigger fill keeps it.
 'marks-swing': [cue(8, 'Two taps'), cue(16, 'Bigger fill'), cue(24, 'Bigger fill'), cue(32, 'Four taps'), cue(40, 'Two taps'), cue(48, 'Three taps'),
  cue(56, 'Three taps'), cue(64, 'Four taps'), cue(72, 'Bigger fill'), cue(80, 'Three taps'), cue(88, 'Bigger fill')],
 'marks-bossa': [cue(8, 'Three taps'), cue(16, 'Three taps'), cue(24, 'Three taps'), cue(36, 'Four taps'), cue(44, 'Three taps'), cue(52, 'Three taps'),
  cue(60, 'Three taps'), cue(72, 'Four taps'), cue(80, 'Three taps'), cue(88, 'Three taps'), cue(96, 'Three taps')],
 'marks-ballad': [cue(4, 'Three taps'), cue(16, 'Four taps'), cue(28, 'Four taps'), cue(40, 'Four taps')],
 'marks-straight': [cue(16, 'Two taps'), cue(32, 'Bigger fill'), cue(48, 'Two taps'), cue(64, 'Bigger fill'), cue(80, 'Two taps')],
 // The drummer marks every one of the fifteen section ends. The size is the form's in the heads and the sax's in the solo.
 'soloist-setups': [cue(8, 'Two soft taps'), cue(16, 'Two soft taps'), cue(24, 'Fill and crash', 25), cue(32, 'Two soft taps'),
  cue(40, 'Fill and crash', 41), cue(47, 'Sax drives'), cue(48, 'Half-bar fill'), cue(49, 'Crash'), cue(55, 'Sax fades'), cue(56, 'Two soft taps'),
  cue(61, 'Sax stops', 63), cue(64, 'Two soft taps'), cue(72, 'Two soft taps'), cue(79, 'Sax drives'), cue(80, 'Half-bar fill'), cue(81, 'Crash'),
  cue(87, 'Harder still'), cue(88, 'Fill again'), cue(89, 'Crash'), cue(95, 'Sax winds down'), cue(96, 'Two soft taps'),
  cue(104, 'Two soft taps'), cue(112, 'Ride and kick'), cue(120, 'Two soft taps')],
 'soloist-follow': [cue(25, 'Sax whispers'), cue(26, 'Band comes down', 36), cue(37, 'Sax climbs', 38), cue(39, 'Band lifts too', 47), cue(48, 'Drum fill')],
 'four-note-exchange': [cue(2, 'Sax call'), cue(3, 'Piano answer'), cue(4, 'Sax repeats'), cue(5, 'Bass answer')],
 'fly-snare-variation': [cue(2, 'First breath'), cue(4, 'Second breath'), cue(6, 'Third breath'), cue(8, 'Last breath')],
 'rhythm-reply': [cue(2, 'Sax run'), cue(3, 'Run ends'), cue(4, 'One bar later')],
 'blues-drum-space': [cue(2, 'Sax run', 3), cue(5, 'Snare?')],
 'synthetic-sax': [cue(14, 'Sax eighths', 15), cue(17, 'Hold A', 18), cue(19, 'Two bars of space', 20), cue(22, 'Offbeats return')],
 'extended-fill': [cue(51, 'Walk four'), cue(52, 'Fill in 3'), cue(53, 'Bridge'), cue(72, 'Fill in 3'), cue(73, 'Head back')],
 'ride-form': [cue(7, 'Hat at Cmaj7'), cue(17, 'Ride at bridge'), cue(25, 'Hat back')],
 'three-over-four': [cue(50, 'Ride in 3', 51), cue(52, 'Back to 4'), cue(58, 'Ride in 3', 59), cue(60, 'Back to 4')],
 'drum-echo': [cue(56, 'Snare–kick'), cue(57, 'Keys echo')],
 'drum-echo-standard': [cue(42, 'Snare pair'), cue(43, 'Keys echo')],
 'ballad-outline': [cue(10, 'G–B–D ↑'), cue(19, 'G–D–B ↓'), cue(94, 'G–B–D ↑')],
 'rim-backbeat': [cue(42, 'Rim 2 & 4', 44), cue(45, 'Pair ends'), cue(58, 'Rim 2 & 4')],
 'bossa-long-short': [cue(3, 'Long–short'), cue(11, 'Long–short'), cue(13, 'A♭ to A', 14), cue(25, 'Long–short'), cue(83, 'Long–short'), cue(85, 'B♭ to A', 86)],
 'common-bass-pedal': [cue(5, 'Bass F–F'), cue(91, 'Bass D–D')],
 'quarter-pedal': [cue(6, 'Foot hat in 4', 7), cue(8, 'Ride returns'), cue(30, 'Foot hat in 4', 31), cue(32, 'Ride returns')],
 'dotted-quarter': [cue(51, 'Keys: 2, 3-and'), cue(52, '1, 2-and'), cue(54, 'Keys: 2-and, 4'), cue(55, '1-and, 3')],
 'eighth-anticipation': [cue(18, 'Bass G, then G on one.'), cue(22, 'Bass E, then E on one.'), cue(78, 'Bass C before one.')],
 'quarter-anticipation': [cue(3, 'Bass C on four.'), cue(23, 'Bass A on four.'), cue(92, 'Bass D before D minor.')],
 'ride-triplet': [cue(18, 'Three ride strokes over two beats.'), cue(31, 'The ride triplet returns.')],
 'bossa-handoff': [cue(18, 'Sing the bass call.', 19), cue(20, 'Follow the keyboard answer.', 21)],
 'ballad-handoff': [cue(32, 'Follow the keyboard’s top voice.', 34), cue(35, 'Bass takes over on three.', 37)],
 'keyboard-handoff': [cue(17, 'Sing the five-note bass line.', 18), cue(19, 'Hear it in the keyboard.', 21)],
 'melodic-handoff': [cue(34, 'Follow the top keyboard note.', 36), cue(37, 'Bass echoes the contour.')],
 'displaced-answer': [cue(23, 'Tap the keyboard’s two accents.'), cue(25, 'Snare answers a beat later.')],
 'rhythm-memory': [cue(31, 'Ride accents two and three.'), cue(33, 'Bass answers on two and four.'), cue(39, 'Keys answer on the offbeats.')],
 'ballad-solo': [cue(21, 'Bass rises. Keys answer on four.', 22), cue(30, 'Hear the exchange return.')],
 straight: [cue(6, 'Listen for the extra bass pluck.', 7), cue(46, 'The broken two returns.', 47)],
 swing: [51, 53, 55].map(bar => cue(bar, 'Ride bell catches the offbeat.')),
 ballad: [cue(47, 'Keys move over the held bass.', 48)],
 'bossa-nova': [cue(34, 'High bass pickup, then keys.'), cue(37, 'Listen for the second reply.')]
};
export type ListeningExample = keyof typeof listeningGuides;

/** Guide recipes are listed newest first; secondary examples follow their release guide. */
export const latestListeningGuide = (Object.keys(listeningGuides) as ListeningExample[])[0];
