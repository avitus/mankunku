# Jazz-standard lick candidates for ear training

Licks 1–100 are short phrases (two to seven notes) rated for Ear Training levels 1–30. Licks 101–169 are the signature phrase of 69 further standards with no limit on length or level. All are phrases from the heads of well-known standards, for audition before any of them joins the curated catalog. **Nothing here is wired into the app**: `standards-lick-candidates.json` beside this file holds the same licks in the `Phrase` shape and no code imports it.

## How the licks were made

- Each lick is the opening (or another plainly recognizable phrase) of the head, two to seven notes long, read from the lead sheets of the Openbook collection (github.com/veltzer/openbook) and transposed to concert C (C minor for the minor-family scales).
- **Scale** is the first of the app's ear-training scales that holds every note of the lick. Four licks fit the major blues scale (1 2 ♭3 3 5 6), which the catalog has as `blues.major` and Ear Training does not offer as a scale type.
- **Level** is `calculateDifficulty` (`src/lib/difficulty/calculate.ts`) with the lick's own scale tones counted as diatonic, raised to the level at which Ear Training allows that many notes (4 notes from level 1, 5 from 6, 6 from 13, 7 from 21). The calculator charges syncopation and leaps heavily, so real melodies land higher than the hand-built cells: 11 licks rate 1–10, 22 rate 11–20 and 67 rate 21–30.
- Lengths: `w` whole, `h` half, `q` quarter, `e` eighth, a dot adds half, `qt` quarter triplet, `ht` half triplet. **Starts** gives the meter and the beat the first note falls on.
- **Feel**: eighth notes are written straight, as everywhere in the catalog, and a lick marked `swing` is meant to be played with swung eighths (the swing setting; the listening page uses the default, the off-beat eighth at 62% of the beat). `straight` marks the bossa novas, Latin and calypso tunes, the soul tune and the few ballads whose line is played in even notes. Triplets are never moved. The app has no per-lick feel today: it swings every lick by the one setting, so a `straight` lick would be swung in Ear Training until that exists.
- **Cut** flags a lick that is not a whole phrase of the head. The test is mechanical, against the written source: the lick is cut at the start when a note shorter than a dotted quarter runs straight into its first note, and at the end when its last note is shorter than a dotted quarter and the melody goes straight on. Seven calls were made by hand (the lyric shows the cut, or shows the motif is whole). A lick that ends on a held note counts as whole even where the held note was shortened. Fifty-three licks are flagged.
- **Adjusted** says where the written rhythm was changed to keep a lick short: long held notes shortened, dotted pairs written as swung eighths, or note values halved or doubled. Pitches were never changed.

## Licks 101–169

These were added so that every standard on the list has a lick. Each is the opening phrase of the head, whole where the melody allows, at whatever level the calculator gives (14 to 82; a lick of eight or more notes is raised to the level at which Ear Training allows that many notes). Where no Ear Training scale holds every note, the Scale column names the nearest scale and the degrees that fall outside it, and those notes are counted as chromatic. The tonic is the tune's key, or the local key of the phrase where the tune starts away from home (Sweet Georgia Brown on its opening dominant, Giant Steps in B, All Blues in G, the minor tunes on their minor tonic).

## Not checked by ear

The pitches come from one written source per tune and have not been played back. Some of that collection was imported automatically from Wikifonia, so a wrong note is possible. Where I could compare with the tune as I know it the two agreed, with one exception: this source starts the So What bass riff on the second degree where recordings start on the root, so that lick begins at the riff's second note, where both agree.

## Copyright

Most of these compositions are still in copyright (a few, such as St. Louis Blues, Tea for Two, Bye Bye Blackbird, Blue Skies, Mack the Knife and I Got Rhythm, are in the public domain in the United States). A two-to-seven-note fragment is the kind of quotation theory books and ear-training material use, but that is a judgement and not legal advice, and this repository is public.

## The first 100 standards

Eighty-eight supplied a lick. The twelve in italics did not: their signature phrase rates above level 30 or does not sit in one scale.

1. A Foggy Day
2. *A Night in Tunisia*
3. Afro Blue
4. *All Blues*
5. All of Me
6. All the Things You Are
7. Alone Together
8. As Time Goes By
9. Autumn Leaves
10. Bags' Groove
11. Beautiful Love
12. Birks' Works
13. Black Orpheus (Manhã de Carnaval)
14. Blue Bossa
15. *Blue Monk*
16. Blue Skies
17. Blue Train
18. Body and Soul
19. Bye Bye Blackbird
20. C Jam Blues
21. *Cantaloupe Island*
22. Caravan
23. Centerpiece
24. Cherokee
25. Corcovado (Quiet Nights)
26. Cry Me a River
27. Days of Wine and Roses
28. Desafinado
29. Don't Get Around Much Anymore
30. *Donna Lee*
31. Doxy
32. Equinox
33. Fly Me to the Moon
34. Footprints
35. Four
36. Freddie Freeloader
37. Georgia on My Mind
38. *Giant Steps*
39. Groovin' High
40. Have You Met Miss Jones?
41. *Honeysuckle Rose*
42. How High the Moon
43. How Insensitive
44. I Got Rhythm
45. I'll Remember April
46. Impressions
47. In a Mellow Tone
48. In a Sentimental Mood
49. It Don't Mean a Thing
50. Just Friends
51. Lester Leaps In
52. Love for Sale
53. *Lullaby of Birdland*
54. Mack the Knife
55. Mercy, Mercy, Mercy
56. Milestones
57. Misty
58. *Moanin'*
59. Moon River
60. Mr. P.C.
61. My Favorite Things
62. My Funny Valentine
63. My Little Suede Shoes
64. Night Train
65. *Now's the Time*
66. *Oleo*
67. On Green Dolphin Street
68. On the Sunny Side of the Street
69. Ornithology
70. Pennies from Heaven
71. Perdido
72. 'Round Midnight
73. Satin Doll
74. Sister Sadie
75. So What
76. Softly, as in a Morning Sunrise
77. Solar
78. Song for My Father
79. Sonnymoon for Two
80. St. Louis Blues
81. St. Thomas
82. Stella by Starlight
83. Stolen Moments
84. Straight, No Chaser
85. Summertime
86. Take Five
87. *Take the "A" Train*
88. Tea for Two
89. Tenor Madness
90. The Girl from Ipanema
91. The Preacher
92. There Will Never Be Another You
93. Tuxedo Junction
94. Walkin'
95. Wave
96. Well, You Needn't
97. What Is This Thing Called Love?
98. When the Saints Go Marching In
99. Work Song
100. Yardbird Suite

## The 100 licks

| # | Standard | Scale | Level | Lick (concert C) | Degrees | Starts | Feel | Cut | Adjusted |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Love for Sale | Major pentatonic | 8 | C5·h. A4·q G4·h | 1 6 5 | 2/2, beat 1 | straight |  | long held notes shortened |
| 2 | Mack the Knife | Major pentatonic | 8 | E4·q G4·q A4·h A4·h | 3 5 6 6 | 4/4, beat 3 | swing |  |  |
| 3 | When the Saints Go Marching In | Major pentatonic | 9 | G4·h E4·h C4·h E4·h D4·h | 5 3 1 3 2 | 4/4, beat 1 | swing | start: 3 notes before it left off |  |
| 4 | Freddie Freeloader | Major pentatonic | 10 | E4·q. D4·h | 3 2 | 4/4, beat 1 | swing |  |  |
| 5 | How High the Moon | Major pentatonic | 13 | G3·q C4·q D4·q D4·h E4·h | 5 1 2 2 3 | 4/4, beat 2 | swing |  |  |
| 6 | Cherokee | Major pentatonic | 14 | E4·h G4·q A4·q C5·h A4·h G4·h | 3 5 6 1 6 5 | 2/2, beat 1 | swing |  | note values halved |
| 7 | Moon River | Major pentatonic | 15 | G4·h. D5·q C5·h | 5 2 1 | 3/4, beat 1 | straight |  |  |
| 8 | Have You Met Miss Jones? | Major pentatonic | 17 | E5·q A4·q G4·q A4·q G4·h | 3 6 5 6 5 | 4/4, beat 1 | swing |  |  |
| 9 | Milestones | Major pentatonic | 17 | C4·q D4·q E4·q D4·e | 1 2 3 2 | 2/2, beat 1 | swing |  |  |
| 10 | Lester Leaps In | Major pentatonic | 18 | G4·e A4·q C5·h C5·h | 5 6 1 1 | 4/4, beat &3 | swing |  |  |
| 11 | Groovin' High | Major pentatonic | 19 | G4·e E4·e G4·e E4·e | 5 3 5 3 | 4/4, beat 1 | swing | start: 2 notes before it left off |  |
| 12 | I Got Rhythm | Major pentatonic | 19 | G4·h A4·e C5·q. D5·h | 5 6 1 2 | 4/4, beat 2 | swing |  |  |
| 13 | I Got Rhythm | Major pentatonic | 19 | D5·h C5·e A4·q. G4·h | 2 1 6 5 | 4/4, beat 2 | swing |  |  |
| 14 | Just Friends | Major pentatonic | 21 | E4·q E4·h D4·qt E4·qt D4·qt | 3 3 2 3 2 | 4/4, beat 4 | swing | end: stops 1 note short | long held notes shortened |
| 15 | My Little Suede Shoes | Major pentatonic | 22 | G3·e C4·e E4·e D4·e | 5 1 3 2 | 4/4, beat &3 | straight | end: stops mid-phrase |  |
| 16 | On the Sunny Side of the Street | Major pentatonic | 22 | E4·e D4·e C4·q D4·q E4·q G4·q | 3 2 1 2 3 5 | 2/2, beat 4 | swing | end: stops 1 note short | dotted pairs written as swung eighths |
| 17 | The Preacher | Major pentatonic | 22 | G4·e G4·e A4·q C5·q E5·h | 5 5 6 1 3 | 4/4, beat 2 | swing |  |  |
| 18 | All of Me | Major pentatonic | 23 | C5·q G4·e E4·h | 1 5 3 | 4/4, beat 1 | swing |  |  |
| 19 | Georgia on My Mind | Major pentatonic | 23 | E4·e G4·h.. E4·e D4·h | 3 5 3 2 | 4/4, beat 1 | swing |  |  |
| 20 | C Jam Blues | Major pentatonic | 25 | G4·e G4·e G4·e G4·e G4·q. C5·e | 5 5 5 5 5 1 | 4/4, beat 1 | swing | start: the first of the four two-note figures is left off |  |
| 21 | Satin Doll | Major pentatonic | 25 | A4·e G4·e A4·e G4·q | 6 5 6 5 | 2/2, beat 1 | swing | end: stops 1 note short | dotted pairs written as swung eighths |
| 22 | In a Sentimental Mood | Major pentatonic | 26 | C4·e D4·e E4·e G4·e A4·e | 1 2 3 5 6 | 4/4, beat 2 | straight | end: stops 2 notes short |  |
| 23 | Mercy, Mercy, Mercy | Major pentatonic | 26 | A4·e G4·q. E4·e C4·e | 6 5 3 1 | 4/4, beat 2 | straight | end: stops mid-phrase |  |
| 24 | Tenor Madness | Major pentatonic | 26 | E4·e C4·q A3·e C4·q | 3 1 6 1 | 4/4, beat 1 | swing | start: 1 note before it left off |  |
| 25 | Well, You Needn't | Major pentatonic | 26 | G3·e C4·e E4·q G4·q | 5 1 3 5 | 4/4, beat 1 | swing | start: 1 note before it left off; end: stops mid-phrase |  |
| 26 | Days of Wine and Roses | Major pentatonic | 28 | G3·q E4·q D4·q E4·q G4·q A4·h G4·h | 5 3 2 3 5 6 5 | 4/4, beat 4 | swing |  | long held notes shortened |
| 27 | Doxy | Major pentatonic | 28 | G4·e C5·e E5·e C5·e G4·e | 5 1 3 1 5 | 4/4, beat &4 | swing | end: stops 1 note short |  |
| 28 | Body and Soul | Major pentatonic | 29 | D4·e E4·e D4·e E4·q D4·q A4·q | 2 3 2 3 2 6 | 4/4, beat &1 | swing | end: stops 1 note short | dotted pairs written as swung eighths |
| 29 | Corcovado (Quiet Nights) | Major pentatonic | 30 | E4·q D4·e E4·e D4·q E4·q | 3 2 3 2 3 | 2/2, beat &1 | straight | end: stops 2 notes short |  |
| 30 | Softly, as in a Morning Sunrise | Minor pentatonic | 4 | C5·h G4·h | 1 5 | 4/4, beat 1 | swing |  |  |
| 31 | Summertime | Minor pentatonic | 18 | G4·e E♭4·e G4·h | 5 ♭3 5 | 4/4, beat 4 | swing |  | dotted pairs written as swung eighths |
| 32 | It Don't Mean a Thing | Minor pentatonic | 22 | G4·q C4·h C4·q E♭4·q G4·h C4·q E♭4·q | 5 1 1 ♭3 5 1 ♭3 | 4/4, beat 4 | swing | end: stops 1 note short |  |
| 33 | Walkin' | Minor pentatonic | 23 | C4·q E♭4·e C4·q. B♭3·q G3·q | 1 ♭3 1 ♭7 5 | 4/4, beat 4 | swing | end: stops 2 notes short |  |
| 34 | Song for My Father | Minor pentatonic | 24 | G3·e C4·e E♭4·e G4·e | 5 1 ♭3 5 | 4/4, beat &3 | straight | end: stops mid-phrase |  |
| 35 | Blue Skies | Minor pentatonic | 25 | C4·h G4·h F4·e E♭4·e F4·q G4·h | 1 5 4 ♭3 4 5 | 4/4, beat 1 | swing |  |  |
| 36 | Blue Train | Minor pentatonic | 27 | C4·e E♭4·e G4·e E♭4·e F4·h | 1 ♭3 5 ♭3 4 | 4/4, beat &2 | swing |  |  |
| 37 | Sonnymoon for Two | Minor pentatonic | 27 | C5·q. B♭4·q G4·q F4·q E♭4·q C4·e | 1 ♭7 5 4 ♭3 1 | 4/4, beat &1 | swing | end: stops 2 notes short |  |
| 38 | Work Song | Minor pentatonic | 27 | C4·e C4·e E♭4·e F4·q G4·q. | 1 1 ♭3 4 5 | 4/4, beat 2 | swing |  |  |
| 39 | Afro Blue | Minor pentatonic | 28 | C4·q G4·q. E♭4·e F4·h | 1 5 ♭3 4 | 3/4, beat 1 | straight |  |  |
| 40 | Summertime | Minor pentatonic | 28 | F4·e E♭4·e F4·e G4·e E♭4·q C4·h | 4 ♭3 4 5 ♭3 1 | 4/4, beat 2 | swing |  | dotted pairs written as swung eighths |
| 41 | Equinox | Minor pentatonic | 29 | G3·e E♭4·q. C4·q. C4·e | 5 ♭3 1 1 | 4/4, beat &4 | swing | end: stops 3 notes short | long held notes shortened |
| 42 | Mr. P.C. | Minor pentatonic | 29 | F4·e F4·e E♭4·e C4·q B♭3·e C4·h | 4 4 ♭3 1 ♭7 1 | 4/4, beat 2 | swing | start: starts mid-phrase |  |
| 43 | Stolen Moments | Minor pentatonic | 29 | C4·e E♭4·e G4·e F4·q | 1 ♭3 5 4 | 4/4, beat &1 | swing | end: stops mid-phrase |  |
| 44 | Bags' Groove | Minor pentatonic | 30 | C4·q G4·h. F4·e E♭4·e F4·q E♭4·e C4·e | 1 5 4 ♭3 4 ♭3 1 | 4/4, beat 4 | swing | end: stops mid-phrase |  |
| 45 | When the Saints Go Marching In | Major | 9 | C4·q E4·q F4·q G4·h | 1 3 4 5 | 4/4, beat 2 | swing |  |  |
| 46 | St. Thomas | Major | 10 | G4·q A4·q E4·q F4·q G4·q | 5 6 3 4 5 | 4/4, beat 1 | straight | start: 1 note before it left off; end: stops 3 notes short |  |
| 47 | All the Things You Are | Major | 13 | C4·w F4·h. C4·q B3·q | 1 4 1 7 | 4/4, beat 1 | swing | end: stops mid-phrase |  |
| 48 | Stella by Starlight | Major | 13 | C5·q B4·q A4·q B4·q C5·q G4·h | 1 7 6 7 1 5 | 4/4, beat 4 | swing |  | long held notes shortened |
| 49 | On Green Dolphin Street | Major | 17 | C5·w B4·qt G4·qt E4·qt | 1 7 5 3 | 4/4, beat 3 | swing | end: stops 1 note short |  |
| 50 | Misty | Major | 19 | G4·e E4·e B3·h | 5 3 7 | 4/4, beat 4 | swing |  |  |
| 51 | Perdido | Major | 20 | D4·e F4·e G4·h | 2 4 5 | 4/4, beat &4 | swing |  |  |
| 52 | Bye Bye Blackbird | Major | 21 | E4·q E4·q E4·q E4·q F4·q E4·q E4·h | 3 3 3 3 4 3 3 | 4/4, beat 1 | swing |  |  |
| 53 | Fly Me to the Moon | Major | 21 | C5·q B4·q A4·e G4·q. F4·q. | 1 7 6 5 4 | 4/4, beat 1 | swing |  |  |
| 54 | I'll Remember April | Major | 21 | E4·q F4·q G4·q F4·q E4·q D4·q C4·q | 3 4 5 4 3 2 1 | 2/2, beat 2 | swing | end: stops 1 note short |  |
| 55 | Pennies from Heaven | Major | 21 | C4·q C4·q C4·q B3·q D4·q D4·q B3·h | 1 1 1 7 2 2 7 | 2/2, beat 1 | swing |  |  |
| 56 | There Will Never Be Another You | Major | 21 | G3·q A3·q B3·q C4·q D4·q E4·q G4·q | 5 6 7 1 2 3 5 | 4/4, beat 4 | swing | end: stops 3 notes short |  |
| 57 | Desafinado | Major | 23 | G4·q A4·e B4·q C5·q | 5 6 7 1 | 4/4, beat &1 | straight | end: stops 1 note short |  |
| 58 | The Girl from Ipanema | Major | 24 | D4·q. B3·e B3·q A3·e D4·q. | 2 7 7 6 2 | 2/2, beat 1 | straight | end: two notes short of "Tall and tan and young and lovely" |  |
| 59 | St. Thomas | Major | 25 | G4·e C5·e B4·e A4·e G4·q | 5 1 7 6 5 | 4/4, beat 2 | straight | end: stops mid-phrase |  |
| 60 | Tea for Two | Major | 25 | F4·q. D4·e E4·q. D4·e | 4 2 3 2 | 4/4, beat 1 | swing | end: stops 1 note short |  |
| 61 | Four | Major | 27 | G4·e A4·e B4·e G4·e A4·e B4·e | 5 6 7 5 6 7 | 4/4, beat &3 | swing |  |  |
| 62 | In a Mellow Tone | Major | 27 | B4·e G4·e A4·e B4·q C5·h | 7 5 6 7 1 | 4/4, beat 2 | swing |  |  |
| 63 | Ornithology | Major | 27 | G3·e C4·e D4·e E4·e F4·e G4·e | 5 1 2 3 4 5 | 4/4, beat &4 | swing | end: stops mid-phrase |  |
| 64 | Wave | Major | 27 | A4·e C5·e B4·e G4·h.. E4·e | 6 1 7 5 3 | 4/4, beat &3 | straight | end: stops mid-phrase |  |
| 65 | Fly Me to the Moon | Major | 28 | A4·q C5·q B4·q A4·q G4·e F4·q. E4·h | 6 1 7 6 5 4 3 | 4/4, beat 3 | swing | start: 1 note before it left off |  |
| 66 | As Time Goes By | Major | 30 | E4·e F4·e E4·e D4·e C4·e D4·q. | 3 4 3 2 1 2 | 4/4, beat &4 | swing |  |  |
| 67 | Don't Get Around Much Anymore | Major | 30 | G4·q F4·e E4·e D4·e C4·e | 5 4 3 2 1 | 2/2, beat &1 | swing | end: stops 1 note short |  |
| 68 | It Don't Mean a Thing | Blues | 22 | G♭4·h F4·e E♭4·q C4·h | ♭5 4 ♭3 1 | 4/4, beat 1 | swing | start: 2 notes before it left off |  |
| 69 | St. Louis Blues | Blues | 24 | F4·e F4·e G♭4·e G4·e | 4 4 ♭5 5 | 4/4, beat &1 | swing | end: stops 1 note short |  |
| 70 | Birks' Works | Blues | 29 | C4·e E♭4·e F4·e G♭4·e G4·e G♭4·e | 1 ♭3 4 ♭5 5 ♭5 | 4/4, beat &3 | swing | end: stops mid-phrase |  |
| 71 | Take Five | Blues | 30 | G3·e C4·e E♭4·e F4·e G♭4·e G4·e | 5 1 ♭3 4 ♭5 5 | 5/4, beat 4 | swing | end: stops mid-phrase |  |
| 72 | Sister Sadie | Blues (major blues) | 28 | C4·q E♭4·e E4·e G4·e | 1 ♭3 3 5 | 4/4, beat &1 | swing | end: stops 3 notes short |  |
| 73 | Tuxedo Junction | Blues (major blues) | 28 | G3·e A3·q C4·h. C4·e E♭4·q. C4·e | 5 6 1 1 ♭3 1 | 2/2, beat &3 | swing | end: stops mid-phrase |  |
| 74 | Straight, No Chaser | Blues (major blues) | 29 | G3·e C4·e D4·e E♭4·e E4·q | 5 1 2 ♭3 3 | 4/4, beat &4 | swing |  |  |
| 75 | Centerpiece | Blues (major blues) | 30 | A3·e C4·e D4·e E♭4·e D4·e C4·q | 6 1 2 ♭3 2 1 | 4/4, beat &4 | swing | end: stops 2 notes short |  |
| 76 | Footprints | Dorian | 14 | B♭4·q A4·q G4·q F4·q D4·q C4·q | ♭7 6 5 4 2 1 | 6/4, beat 1 | swing | start: 1 note before it left off | rhythm evened to quarters |
| 77 | So What | Dorian | 16 | A4·q. G4·e | 6 5 | 4/4, beat 1 | swing |  | the horn answer |
| 78 | Impressions | Dorian | 22 | C4·h D4·e F4·e E♭4·e C4·h | 1 2 4 ♭3 1 | 4/4, beat 1 | swing |  | long held notes shortened |
| 79 | Impressions | Dorian | 28 | C5·q E♭5·q A4·q C5·e G4·h | 1 ♭3 6 1 5 | 4/4, beat 1 | swing |  |  |
| 80 | So What | Dorian | 30 | G3·e A3·e B♭3·e C4·e D4·e B♭3·e C4·h | 5 6 ♭7 1 2 ♭7 1 | 4/4, beat 2 | swing | start: starts on the riff's second note | bass riff from its second note |
| 81 | A Foggy Day | Mixolydian | 8 | G4·q G4·q G4·q B♭4·h | 5 5 5 ♭7 | 4/4, beat 2 | swing |  |  |
| 82 | Yardbird Suite | Mixolydian | 12 | C5·q. G4·q A4·q B♭4·q. | 1 5 6 ♭7 | 4/4, beat &1 | swing |  |  |
| 83 | What Is This Thing Called Love? | Mixolydian | 26 | G4·q G4·e G4·e B♭4·q B♭4·q A4·q A4·h | 5 5 5 ♭7 ♭7 6 6 | 2/2, beat 1 | swing |  |  |
| 84 | Night Train | Mixolydian | 28 | E4·e D4·e C4·e B♭3·e G3·q | 3 2 1 ♭7 5 | 4/4, beat 1 | swing | start: 1 note before it left off; end: stops 3 notes short | dotted pairs written as swung eighths |
| 85 | Autumn Leaves | Minor (Aeolian) | 10 | C4·q D4·q E♭4·q A♭4·h | 1 2 ♭3 ♭6 | 4/4, beat 2 | swing |  |  |
| 86 | Autumn Leaves | Minor (Aeolian) | 10 | B♭3·q C4·q D4·q G4·h | ♭7 1 2 5 | 4/4, beat 2 | swing |  |  |
| 87 | How High the Moon | Minor (Aeolian) | 10 | G3·q C4·q D4·q E♭4·h | 5 1 2 ♭3 | 4/4, beat 2 | swing |  |  |
| 88 | Beautiful Love | Minor (Aeolian) | 13 | B♭3·q C4·q D4·q E♭4·q G4·h | ♭7 1 2 ♭3 5 | 4/4, beat 1 | swing |  |  |
| 89 | My Favorite Things | Minor (Aeolian) | 13 | C4·q G4·q G4·q D4·q C4·q | 1 5 5 2 1 | 3/4, beat 1 | swing |  |  |
| 90 | My Funny Valentine | Minor (Aeolian) | 14 | C4·h D4·q E♭4·q D4·q. | 1 2 ♭3 2 | 4/4, beat 1 | straight | end: ends on the fourth of six notes ("My funny val-") |  |
| 91 | Caravan | Minor (Aeolian) | 17 | G4·q A♭4·q G4·q D4·q F4·q G4·q | 5 ♭6 5 2 4 5 | 2/2, beat 1 | straight | end: stops 3 notes short | long held notes shortened |
| 92 | My Funny Valentine | Minor (Aeolian) | 21 | C4·h D4·q E♭4·q B♭4·h A♭4·q G4·q F4·h | 1 2 ♭3 ♭7 ♭6 5 4 | 4/4, beat 1 | straight |  |  |
| 93 | Alone Together | Minor (Aeolian) | 23 | C4·e D4·q. E♭4·e G4·h | 1 2 ♭3 5 | 4/4, beat &2 | swing |  |  |
| 94 | How Insensitive | Minor (Aeolian) | 26 | G4·e A♭4·q G4·q | 5 ♭6 5 | 4/4, beat 1 | straight | end: stops 2 notes short | long held notes shortened |
| 95 | Black Orpheus (Manhã de Carnaval) | Minor (Aeolian) | 27 | G3·q E♭4·ht D4·qt C4·qt | 5 ♭3 2 1 | 4/4, beat 4 | straight | end: stops 1 note short |  |
| 96 | Blue Train | Minor (Aeolian) | 27 | G4·e B♭4·e D5·e B♭4·e C5·h | 5 ♭7 2 ♭7 1 | 4/4, beat &2 | swing |  |  |
| 97 | 'Round Midnight | Minor (Aeolian) | 28 | G3·e C4·e D4·e G4·e E♭4·h | 5 1 2 5 ♭3 | 4/4, beat 3 | straight |  | written at double the note values |
| 98 | Cry Me a River | Minor (Aeolian) | 28 | C5·e G4·e E♭4·e D4·e C4·h | 1 5 ♭3 2 1 | 4/4, beat &3 | swing | start: the held opening note ("Now") is left off |  |
| 99 | Blue Bossa | Minor (Aeolian) | 30 | G4·q. F4·e E♭4·e D4·q C4·h | 5 4 ♭3 2 1 | 4/4, beat 1 | straight | start: 1 note before it left off |  |
| 100 | Solar | Melodic minor | 27 | C4·q. B3·q D4·e C4·e | 1 7 2 1 | 4/4, beat &1 | swing |  |  |
| 101 | But Not for Me | Major pentatonic | 14 | D4·q E4·q D4·q E4·h D4·q C4·h | 2 3 2 3 2 1 | 4/4, beat 2 | swing |  |  |
| 102 | Giant Steps | Harmonic minor | 16 | G4·h E♭4·h C4·h A♭3·q. B3·h | 5 ♭3 1 ♭6 7 | 4/4, beat 1 | swing |  |  |
| 103 | Tune Up | Major + ♭2 | 16 | G4·h. F4·q D♭4·h D4·h E4·h | 5 4 ♭2 2 3 | 4/4, beat 1 | swing |  |  |
| 104 | Someday My Prince Will Come | Major + ♭6 | 19 | G4·h. C5·h A♭4·q B4·h A4·q A4·h | 5 1 ♭6 7 6 6 | 3/4, beat 1 | swing |  |  |
| 105 | Dolphin Dance | Major | 20 | E4·e F4·e G4·e D4·h | 3 4 5 2 | 4/4, beat 3 | swing |  |  |
| 106 | Waltz for Debby | Major | 20 | G4·h. C4·h. F4·h. B3·h. E4·h | 5 1 4 7 3 | 3/4, beat 1 | swing |  |  |
| 107 | It Could Happen to You | Mixolydian | 22 | G4·h. A4·q B♭4·q A4·q E5·h | 5 6 ♭7 6 3 | 4/4, beat 1 | swing |  |  |
| 108 | If I Were a Bell | Major pentatonic | 23 | E4·q E4·q E4·e C4·e C4·e C4·q | 3 3 3 1 1 1 | 2/2, beat 3 | swing |  | dotted pairs written as swung eighths |
| 109 | Mood Indigo | Blues (major blues) | 26 | E4·h E♭4·e E4·q E4·h | 3 ♭3 3 3 | 4/4, beat 1 | swing |  |  |
| 110 | Killer Joe | Major | 29 | C5·q. C5·e F4·q E4·e G4·h | 1 1 4 3 5 | 4/4, beat 1 | swing | start: the first three two-note figures are left off |  |
| 111 | Blue in Green | Minor (Aeolian) | 31 | D5·h. C5·q B♭4·h. A♭4·q G4·h. F4·q E♭4·q C5·h | 2 1 ♭7 ♭6 5 4 ♭3 1 | 4/4, beat 1 | straight |  |  |
| 112 | Now's the Time | Major pentatonic | 31 | G4·e C5·e C5·e D5·e G4·e C5·q | 5 1 1 2 5 1 | 4/4, beat &4 | swing |  |  |
| 113 | Speak Low | Major pentatonic | 31 | G3·q E4·h D4·qt A3·qt D4·qt E4·h | 5 3 2 6 2 3 | 4/4, beat 4 | swing |  | long held notes shortened |
| 114 | Lullaby of Birdland | Minor (Aeolian) | 32 | G4·e G4·e F4·e E♭4·e D4·e C4·q. | 5 5 4 ♭3 2 1 | 4/4, beat 1 | swing |  |  |
| 115 | Darn That Dream | Mixolydian + ♭6 | 33 | G4·q C5·q A♭4·q. A♭4·e A4·q D5·q B♭4·q. | 5 1 ♭6 ♭6 6 2 ♭7 | 4/4, beat 1 | swing |  |  |
| 116 | Maiden Voyage | Minor pentatonic + ♭2 | 33 | G3·e C4·h.. B♭3·e C4·e D♭4·e E♭4·e B♭3·h | 5 1 ♭7 1 ♭2 ♭3 ♭7 | 4/4, beat 4 | straight |  | a repeated note read as tied; long held notes shortened |
| 117 | You Don't Know What Love Is | Minor (Aeolian) | 33 | G3·e D4·e D4·h+e C4·q E♭4·e E♭4·h | 5 2 2 1 ♭3 ♭3 | 4/4, beat &4 | swing |  |  |
| 118 | One Note Samba | Major pentatonic | 34 | G4·q G4·e G4·q G4·e G4·q G4·q G4·q G4·q. | 5 5 5 5 5 5 5 5 | 4/4, beat &3 | straight |  |  |
| 119 | Whisper Not | Minor (Aeolian) | 36 | B♭3·e F4·h.. B♭3·e F4·h.. G4·e A♭4·h | ♭7 4 ♭7 4 5 ♭6 | 4/4, beat 4 | swing |  |  |
| 120 | Honeysuckle Rose | Major | 37 | G4·e F4·e A3·e C4·e E4·h | 5 4 6 1 3 | 2/2, beat 1 | swing |  |  |
| 121 | Invitation | Dorian | 38 | D4·qt E♭4·qt D5·qt A4·h | 2 ♭3 2 6 | 4/4, beat 1 | swing |  |  |
| 122 | Nica's Dream | Minor (Aeolian) | 38 | G4·q D5·q. C5·q G4·q E♭4·e G4·h | 5 2 1 5 ♭3 5 | 2/2, beat 4 | straight |  | long held notes shortened |
| 123 | Joy Spring | Major pentatonic | 39 | G3·e C4·e G4·h+e E4·e D4·e C4·e D4·q E4·q | 5 1 5 3 2 1 2 3 | 4/4, beat &4 | swing |  | 12/8 notation rewritten as swung eighths; long held notes shortened |
| 124 | Night and Day | Major + ♭3 | 39 | G4·q G4·e G4·h+e F4·qt E4·qt E♭4·qt E4·h | 5 5 5 4 3 ♭3 3 | 4/4, beat 3 | swing |  | long held notes shortened |
| 125 | Over the Rainbow | Major | 39 | C4·h C5·h B4·q G4·e A4·e B4·q C5·q | 1 1 7 5 6 7 1 | 4/4, beat 1 | swing |  |  |
| 126 | Recorda-Me | Dorian | 40 | G4·e D5·e E♭5·e G4·e E♭4·e A4·h | 5 2 ♭3 5 ♭3 6 | 4/4, beat &2 | straight |  |  |
| 127 | Watermelon Man | Minor pentatonic | 40 | B♭4·q C4·e C4·e E♭4·e F4·q C4·h | ♭7 1 1 ♭3 4 1 | 4/4, beat 1 | straight |  | long held notes shortened |
| 128 | Bluesette | Major + ♭6 | 41 | G3·q A3·q B3·q C4·q D4·q E4·q F4·h A3·q A♭3·h | 5 6 7 1 2 3 4 6 ♭6 | 3/4, beat 1 | swing |  |  |
| 129 | I Can't Get Started | Major | 41 | C4·e E4·e G4·e B4·q C5·e A4·q E4·e F4·q G4·h | 1 3 5 7 1 6 3 4 5 | 4/4, beat &3 | swing |  |  |
| 130 | I Remember Clifford | Major | 41 | A3·e C4·e E4·e G4·e F4·e C4·e D4·e E4·e E4·h | 6 1 3 5 4 1 2 3 3 | 4/4, beat &1 | swing |  |  |
| 131 | Just in Time | Blues (major blues) | 41 | E4·q E♭4·q E4·h. E♭4·q E4·q D4·q E4·q E♭4·q E4·h | 3 ♭3 3 ♭3 3 2 3 ♭3 3 | 2/2, beat 1 | swing |  |  |
| 132 | Out of Nowhere | Bebop dominant | 41 | G4·e A4·e B4·e D5·h.. C5·q G4·q A4·q B♭4·h B♭4·h | 5 6 7 2 1 5 6 ♭7 ♭7 | 4/4, beat 1 | swing |  |  |
| 133 | Scrapple from the Apple | Major + ♭2 | 41 | D♭4·e D4·e F4·e E4·e D4·e C4·e A3·e D4·e G4·e | ♭2 2 4 3 2 1 6 2 5 | 4/4, beat &1 | swing |  |  |
| 134 | The Nearness of You | Major | 41 | G3·e C4·e D4·e E4·h G4·q F4·e E4·e D4·q F4·h | 5 1 2 3 5 4 3 2 4 | 4/4, beat &3 | swing |  |  |
| 135 | All Blues | Major | 42 | E4·11/8 G3·e E4·e F4·e E4·h | 3 5 3 4 3 | 6/4, beat 1 | swing |  | written at double the note values |
| 136 | Moanin' | Minor pentatonic | 43 | C4·q C4·e E♭4·et E♭4·et C4·et G3·et B♭3·q C4·q | 1 1 ♭3 ♭3 1 5 ♭7 1 | 4/4, beat &1 | swing |  |  |
| 137 | Anthropology | Major + ♭2 ♭3 | 44 | C4·e E4·e D4·e D♭4·e F4·e E♭4·e E4·e G4·e | 1 3 2 ♭2 4 ♭3 3 5 | 4/4, beat 1 | swing |  |  |
| 138 | Blue Monk | Bebop dominant + ♭5 | 45 | E4·e F4·e G♭4·e G4·h+e A4·e B♭4·e B4·e C5·h | 3 4 ♭5 5 6 ♭7 7 1 | 4/4, beat 1 | swing |  |  |
| 139 | Epistrophy | Mixolydian + ♭2 | 50 | C4·e D♭4·e A4·e B♭4·q. C4·e D♭4·e A4·e B♭4·q. | 1 ♭2 6 ♭7 1 ♭2 6 ♭7 | 4/4, beat 2 | swing |  |  |
| 140 | Nardis | Harmonic minor | 50 | G4·h C5·e B3·e C4·e C5·e B4·q. A♭4·e G4·h | 5 1 7 1 1 7 ♭6 5 | 4/4, beat 3 | swing |  | long held notes shortened |
| 141 | Stompin' at the Savoy | Major | 50 | E4·q. G4·q G3·e A3·e E4·e B3·q G3·e A3·q. | 3 5 5 6 3 7 5 6 | 2/2, beat 3 | swing |  |  |
| 142 | Naima | Major pentatonic | 51 | E4·h.. D4·s G4·s A3·h | 3 2 5 6 | 4/4, beat 1 | straight |  |  |
| 143 | Au Privave | Major + ♭3 | 52 | C4·e B3·e C4·e G3·e E4·e E♭4·e E4·e G3·e | 1 7 1 5 3 ♭3 3 5 | 4/4, beat 1 | swing |  |  |
| 144 | Take the "A" Train | Major pentatonic + ♭6 | 52 | G4·e E5·q. G4·q C5·q E5·e A♭4·h | 5 3 5 1 3 ♭6 | 4/4, beat 1 | swing |  | long held notes shortened |
| 145 | What's New? | Minor (Aeolian) + 3 7 | 52 | B4·q. C5·q. C5·et B♭4·et A♭4·et G4·e F4·e E4·e E♭4·h | 7 1 1 ♭7 ♭6 5 4 3 ♭3 | 4/4, beat 3 | swing |  | long held notes shortened |
| 146 | Airegin | Minor (Aeolian) + ♭2 | 53 | C4·et D4·et C4·et G3·h C4·et D4·et C4·et A♭3·q. D♭4·e | 1 2 1 5 1 2 1 ♭6 ♭2 | 4/4, beat 1 | swing |  |  |
| 147 | Cantaloupe Island | Minor pentatonic | 53 | C4·e C4·e E♭4·e F4·e F4·h+e E♭4·e F4·e G4·e B♭3·e C4·e | 1 1 ♭3 4 4 ♭3 4 5 ♭7 1 | 4/4, beat 4 | straight |  |  |
| 148 | Embraceable You | Major | 53 | A4·q B4·q C5·q A4·q B4·q C5·q D5·e G4·e G4·q G4·h | 6 7 1 6 7 1 2 5 5 5 | 4/4, beat 2 | swing |  |  |
| 149 | Lover Man | Minor (Aeolian) | 53 | C4·e D4·e C4·e F4·q C4·e D4·e E♭4·e C4·e G4·e F4·h | 1 2 1 4 1 2 ♭3 1 5 4 | 4/4, beat &1 | swing |  |  |
| 150 | My One and Only Love | Major | 53 | G3·e A3·e C4·e D4·e E4·e B4·e G4·e A4·q D5·q B4·1/3 | 5 6 1 2 3 7 5 6 2 7 | 2/2, beat &1 | swing |  | dotted pairs written as swung eighths |
| 151 | My Romance | Major | 53 | E4·e F4·e G4·h. E4·e F4·e G4·q A4·q B4·q C5·q C5·h | 3 4 5 3 4 5 6 7 1 1 | 2/2, beat 4 | swing |  |  |
| 152 | Someone to Watch Over Me | Major | 53 | C4·e D4·e E4·e G4·e A4·e C5·e D5·e D5·q C5·e B4·h | 1 2 3 5 6 1 2 2 1 7 | 4/4, beat 2 | swing |  |  |
| 153 | Star Eyes | Major pentatonic | 53 | D4·h C4·h C4·e D4·e E4·e G4·e E4·e G4·e D4·h C4·h | 2 1 1 2 3 5 3 5 2 1 | 4/4, beat 1 | swing |  |  |
| 154 | Stardust | Major | 53 | C4·e E4·e C4·e D4·e B3·e C4·e A3·e B3·e A3·e G3·h | 1 3 1 2 7 1 6 7 6 5 | 4/4, beat &1 | swing |  |  |
| 155 | The Shadow of Your Smile | Melodic minor + ♭6 | 53 | G3·e C4·e D4·e E♭4·e G4·e A3·h. D4·q B3·h. A♭3·q G3·h | 5 1 2 ♭3 5 6 2 7 ♭6 5 | 4/4, beat &2 | straight |  |  |
| 156 | Oleo | Major | 54 | C4·q G3·e D4·q. C4·q G3·e E4·q F4·q E4·e | 1 5 2 1 5 3 4 3 | 4/4, beat &1 | swing |  |  |
| 157 | A Night in Tunisia | Blues + ♭6 7 | 57 | G3·e A♭3·et B3·et E♭4·et B♭4·h A♭4·e E♭4·e G♭4·e G4·q. | 5 ♭6 7 ♭3 ♭7 ♭6 ♭3 ♭5 5 | 4/4, beat &4 | straight |  |  |
| 158 | Things Ain't What They Used to Be | Major pentatonic | 65 | G3·et C4·et E4·et G4·et A4·et G4·q A4·e C4·h E4·q. | 5 1 3 5 6 5 6 1 3 | 4/4, beat 1.3333333333333333 | swing |  |  |
| 159 | Billie's Bounce | Blues (major blues) + ♭5 | 66 | G4·e G♭4·e G4·e C5·e E♭5·e E5·e C5·e A4·e C5·q A4·e C5·e | 5 ♭5 5 1 ♭3 3 1 6 1 6 1 | 4/4, beat &4 | swing |  |  |
| 160 | Like Someone in Love | Major | 66 | E4·q E4·h E4·q E4·q A4·q G4·q E4·q D4·q D4·h B4·q G4·h | 3 3 3 3 6 5 3 2 2 7 5 | 2/2, beat 1 | swing |  |  |
| 161 | Lullaby of the Leaves | Blues + 2 | 66 | C4·q. D4·e E♭4·q. F4·e G♭4·q G4·q E♭5·q. D5·e C5·q. D5·e C5·q. | 1 2 ♭3 4 ♭5 5 ♭3 2 1 2 1 | 2/2, beat 1 | swing |  |  |
| 162 | Lush Life | Major pentatonic | 66 | G3·e C4·e C4·e C4·e C4·e D4·e D4·e D4·e D4·e E4·qt E4·qt E4·q+et | 5 1 1 1 1 2 2 2 2 3 3 3 | 2/2, beat &4 | straight |  |  |
| 163 | Polka Dots and Moonbeams | Major | 66 | G3·e A3·e B3·e C4·e D4·e E4·e G4·e E4·q D4·e C4·e B3·e A3·q. | 5 6 7 1 2 3 5 3 2 1 7 6 | 4/4, beat &1 | swing |  |  |
| 164 | Skylark | Major | 66 | A4·h A4·h. G4·e C5·e B4·e A4·e G4·e F4·e E4·e E4·q E4·h | 6 6 5 1 7 6 5 4 3 3 3 | 2/2, beat 1 | swing |  | dotted pairs written as swung eighths |
| 165 | Sophisticated Lady | Bebop dominant + ♭6 | 66 | B♭3·q A3·h+e C4·e E4·e G4·e B♭4·q A4·q A♭4·q G4·e E4·e B3·h | ♭7 6 1 3 5 ♭7 6 ♭6 5 3 7 | 2/2, beat 4 | swing |  |  |
| 166 | Sweet Georgia Brown | Major pentatonic | 66 | C4·q D4·q E4·q C4·q G4·q E4·q A4·q G4·q C5·h G4·e E4·q C4·h | 1 2 3 1 5 3 6 5 1 5 3 1 | 4/4, beat 1 | swing |  |  |
| 167 | There Is No Greater Love | Major + ♭5 | 66 | B4·q C5·q D5·q C5·q B4·q A4·q. E4·e G4·q G♭4·q F4·q C4·q E4·h | 7 1 2 1 7 6 3 5 ♭5 4 1 3 | 2/2, beat 2 | swing |  |  |
| 168 | Donna Lee | Bebop dominant + ♭6 | 79 | B4·et C5·et B4·et A4·e A♭4·e G4·e F4·e E4·e G4·e A4·e B♭4·et C5·et B♭4·et | 7 1 7 6 ♭6 5 4 3 5 6 ♭7 1 ♭7 | 4/4, beat 3 | swing | end: stops mid-phrase |  |
| 169 | Confirmation | Major + ♭2 ♭6 | 82 | E4·e G4·q E4·e F4·e E4·e B3·et C4·et D♭4·et D4·e A4·e F4·e D4·e E4·e A♭3·q D4·e C4·e | 3 5 3 4 3 7 1 ♭2 2 6 4 2 3 ♭6 2 1 | 4/4, beat 1 | swing |  |  |

## Standards with no lick yet

One standard on the list still has no lick.

| Standard | Why there is no lick |
|---|---|
| Sugar | the source collection has a different tune of this name (a 1920s song, not the Stanley Turrentine tune) |
