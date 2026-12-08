# STT context hint A/B report

## qwen

| condition | from↓ | to↑ | over-bias | echo dropped | echo in output | p50 ms | p95 ms | CER | CER n |
|---|---|---|---|---|---|---|---|---|---|
| none | 33 | 30 | 0 | 0 | 0 | 855 | 1252 | - | 0 |
| 50 | 8 | 96 | 4 | 40 | 0 | 894 | 1540 | - | 0 |
| 100 | 20 | 82 | 5 | 27 | 0 | 894 | 1397 | - | 0 |
| all | 11 | 93 | 6 | 32 | 0 | 927 | 1484 | - | 0 |

## whisper

| condition | from↓ | to↑ | over-bias | echo dropped | echo in output | p50 ms | p95 ms | CER | CER n |
|---|---|---|---|---|---|---|---|---|---|
| none | 96 | 15 | 0 | 0 | 0 | 588 | 2395 | - | 0 |
| hotwords/50 | 70 | 52 | 10 | 0 | 0 | 820 | 5041 | - | 0 |
| hotwords/100 | 70 | 51 | 12 | 0 | 0 | 790 | 4443 | - | 0 |
| hotwords/all | 66 | 55 | 12 | 0 | 0 | 831 | 3411 | - | 0 |
| initial_prompt/50 | 48 | 66 | 8 | 1 | 0 | 739 | 4023 | - | 0 |
| initial_prompt/100 | 47 | 98 | 6 | 0 | 0 | 743 | 4021 | - | 0 |
| initial_prompt/all | 49 | 67 | 11 | 0 | 0 | 748 | 4028 | - | 0 |

Notes: from/to = glossary pair occurrences (approximate ground truth). over-bias = distinct hint terms newly appearing vs none output and human summary. echo dropped = segments is_hint_echo flagged inside the adapter (counted via wrapper); echo in output = segments still flagged in returned output.
