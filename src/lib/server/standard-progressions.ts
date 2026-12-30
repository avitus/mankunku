// Count attacks from the start of a single score. A shorter listening draft
// needs a musical endpoint of its own. Neither levels nor bar counts pick it.
type Stop = [attacks: number, boundary: string];
export const stageEnds: Record<string, [Stop] | [Stop, Stop]> = {
	'head-1024-full': [[3, 'The title call is framed by quarter rests.']],
	'head-1054-full': [[6, 'The opening call holds through its tie before the eighth rest.']],
	'head-1083-full': [
		[3, 'The opening figure settles on a half note before the matching figure.'],
		[6, 'Both calls have landed on half notes. The rising reply follows.']
	],
	'head-1-full': [[3, 'The title call rests on its long third note before the triplet reply.']],
	'head-2-full': [[4, 'The pickup reaches its whole note before the written rest.']],
	'head-4-full': [[5, 'The five-note title has landed on its syncopated hold before the answer.']],
	'head-44-full': [[4, 'The first title call holds through the tie before the second pickup.']],
	'head-70-full': [[5, 'The first call holds across the barline before the answering pickup.']],
	'head-68-full': [[4, 'The accented opening ends with the tie before the two-note echo.']],
	'head-0': [[9, 'The first four-bar statement settles on a half note before the next pickup.']],
	'head-5': [[5, 'The written rest separates this syncopated call from its reply.']],
	'head-31': [[3, 'The first call ends on a tie before the second call begins.']],
	'head-58': [[5, 'The repeated notes reach their half note before the figure moves down.']],
	'head-63': [[3, 'The first title call runs through the dotted quarter before its echo.']],
	'head-79': [[4, 'The first figure reaches its dotted quarter before the repeat.']],
	'head-85': [[5, 'The tied ending closes the first pair of calls before the new pickup.']],
	'head-84': [[6, 'The six-note title call finishes at the written eighth rest.']],
	'head-104': [[4, 'The first group of repeated notes reaches its sustained ending before the response.']],
	'head-115': [[8, 'The dotted half note closes the first clause before the two upbeat eighths.']],
	'head-118': [[4, 'The three pickups lead to a complete tie before the matching pickup.']],
	'std-061': [[3, 'An eighth rest separates the first compact figure from its answer.']],
	'std-138': [[4, 'The first blues figure comes to rest for two and a half beats before the answer.']],
	'std-139': [[4, 'The first figure closes on a dotted quarter before the rhythm repeats.']],
	'std-143': [[4, 'A full beat of silence separates the two four-note figures.']],
	'std-119': [
		[2, 'The opening two-note question has a sustained landing before the sequence repeats.'],
		[4, 'Two matching questions have each settled before the final response.']
	]
};
