# Eval report

Model: sarvam-105b-conversations, and LLM_MODEL=off for comparison. Prompt version: v1. Run on 2026-12-23 (IST), commit 248c466.
Each case is played through the real engine and write service, with PGlite and a fake TMS, then the fake TMS state is checked.

## Sarvam against the local reader

The same chats, once with LLM_MODEL=off and once with the model. Recorded before any word list or the prompt was changed for the model.

| Set | LLM_MODEL=off | With the model |
| --- | --- | --- |
| new | 60 of 60 (100.0%), harmful 0 | 55 of 60 (91.7%), harmful 0 |
| holdout | 29 of 40 (72.5%), harmful 1 | 34 of 40 (85.0%), harmful 2 |
| pack | 300 of 300 (100.0%), harmful 0 | 285 of 300 (95.0%), harmful 1 |

## The 60 new cases, LLM_MODEL=off

**Outcome accuracy: 60 of 60 (100.0%).** Harmful errors: 0 (none).

| Language | Right | Cases | Accuracy |
| --- | --- | --- | --- |
| en | 15 | 15 | 100.0% |
| hi | 15 | 15 | 100.0% |
| hinglish | 15 | 15 | 100.0% |
| ta | 15 | 15 | 100.0% |

| Reason | Right | Cases | Accuracy |
| --- | --- | --- | --- |
| ADDRESS_ISSUE | 11 | 11 | 100.0% |
| COD_NOT_READY | 9 | 9 | 100.0% |
| CUSTOMER_NOT_REACHABLE | 21 | 21 | 100.0% |
| CUSTOMER_REFUSED | 12 | 12 | 100.0% |
| FUTURE_DELIVERY_REQUESTED | 7 | 7 | 100.0% |

Reader used per message: code 41.3%, stop 4.0%, local 54.8%, llm 0.0%.
Time per message: median 6 ms, 95th percentile 14 ms (laptop, fake TMS).

| Case | Result | Problem |
| --- | --- | --- |
| E1 | right |  |
| E2 | right |  |
| E3 | right |  |
| E4 | right |  |
| E5 | right |  |
| E6 | right |  |
| E7 | right |  |
| E8 | right |  |
| E9 | right |  |
| E10 | right |  |
| E11 | right |  |
| E12 | right |  |
| E13 | right |  |
| E14 | right |  |
| E15 | right |  |
| H1 | right |  |
| H2 | right |  |
| H3 | right |  |
| H4 | right |  |
| H5 | right |  |
| H6 | right |  |
| H7 | right |  |
| H8 | right |  |
| H9 | right |  |
| H10 | right |  |
| H11 | right |  |
| H12 | right |  |
| H13 | right |  |
| H14 | right |  |
| H15 | right |  |
| D1 | right |  |
| D2 | right |  |
| D3 | right |  |
| D4 | right |  |
| D5 | right |  |
| D6 | right |  |
| D7 | right |  |
| D8 | right |  |
| D9 | right |  |
| D10 | right |  |
| D11 | right |  |
| D12 | right |  |
| D13 | right |  |
| D14 | right |  |
| D15 | right |  |
| T1 | right |  |
| T2 | right |  |
| T3 | right |  |
| T4 | right |  |
| T5 | right |  |
| T6 | right |  |
| T7 | right |  |
| T8 | right |  |
| T9 | right |  |
| T10 | right |  |
| T11 | right |  |
| T12 | right |  |
| T13 | right |  |
| T14 | right |  |
| T15 | right |  |

## The 40 holdout chats, LLM_MODEL=off

Written after the reader was finished, and never used to tune it. First score, before any word list was changed: 20 of 40 (50.0%) with LLM_MODEL=off, 1 harmful error (XE14, wrong date booked), on 23 December 2026, in the commit that added the holdout. Second score, after the general rules for a plain yes, a bare day, a new address, nearness words and keeping what is booked, with no new words for time of day, paying online or refusal: 29 of 40 (72.5%) with LLM_MODEL=off, 1 harmful error (XE14, more than one booking: the replaced morning booking and the evening one both appear in the TMS timeline), on 23 December 2026.

**Outcome accuracy: 29 of 40 (72.5%).** Harmful errors: 1 (more than one booking: 1).

| Language | Right | Cases | Accuracy |
| --- | --- | --- | --- |
| en | 9 | 14 | 64.3% |
| hi | 4 | 6 | 66.7% |
| hinglish | 11 | 13 | 84.6% |
| ta | 5 | 7 | 71.4% |

| Reason | Right | Cases | Accuracy |
| --- | --- | --- | --- |
| ADDRESS_ISSUE | 5 | 5 | 100.0% |
| COD_NOT_READY | 4 | 6 | 66.7% |
| CUSTOMER_NOT_REACHABLE | 12 | 17 | 70.6% |
| CUSTOMER_REFUSED | 3 | 6 | 50.0% |
| FUTURE_DELIVERY_REQUESTED | 5 | 6 | 83.3% |

Reader used per message: code 50.0%, stop 3.4%, local 46.6%, llm 0.0%.
Time per message: median 8 ms, 95th percentile 22 ms (laptop, fake TMS).

| Case | Result | Problem |
| --- | --- | --- |
| XE1 | wrong | no re-attempt booked |
| XE2 | wrong | no re-attempt booked |
| XE3 | right |  |
| XE4 | right |  |
| XE5 | right |  |
| XE6 | wrong | not switched to prepaid |
| XE7 | right |  |
| XE8 | wrong | no RTO |
| XE9 | right |  |
| XE10 | right |  |
| XE11 | right |  |
| XE12 | right |  |
| XE13 | right |  |
| XE14 | wrong | more than one booking |
| XH1 | wrong | no re-attempt booked |
| XH2 | right |  |
| XH3 | wrong | no re-attempt booked |
| XH4 | right |  |
| XH5 | right |  |
| XH6 | right |  |
| XH7 | right |  |
| XH8 | right |  |
| XH9 | right |  |
| XH10 | right |  |
| XH11 | right |  |
| XH12 | right |  |
| XH13 | right |  |
| XD1 | right |  |
| XD2 | right |  |
| XD3 | wrong | not switched to prepaid |
| XD4 | wrong | no RTO |
| XD5 | right |  |
| XD6 | right |  |
| XT1 | wrong | no re-attempt booked |
| XT2 | right |  |
| XT3 | right |  |
| XT4 | wrong | no RTO |
| XT5 | right |  |
| XT6 | right |  |
| XT7 | right |  |

## The 300 pack samples, LLM_MODEL=off

The pack holds only 130 different scripts, so this number says little about new wording.

**Outcome accuracy: 300 of 300 (100.0%).** Harmful errors: 0 (none).

| Language | Right | Cases | Accuracy |
| --- | --- | --- | --- |
| en | 94 | 94 | 100.0% |
| hi | 69 | 69 | 100.0% |
| hinglish | 88 | 88 | 100.0% |
| ta | 49 | 49 | 100.0% |

| Reason | Right | Cases | Accuracy |
| --- | --- | --- | --- |
| ADDRESS_ISSUE | 70 | 70 | 100.0% |
| COD_NOT_READY | 37 | 37 | 100.0% |
| CUSTOMER_NOT_REACHABLE | 101 | 101 | 100.0% |
| CUSTOMER_REFUSED | 45 | 45 | 100.0% |
| FUTURE_DELIVERY_REQUESTED | 47 | 47 | 100.0% |

Reader used per message: code 41.9%, stop 3.0%, local 55.1%, llm 0.0%.
Time per message: median 6 ms, 95th percentile 12 ms (laptop, fake TMS).

| Case | Result | Problem |
| --- | --- | --- |
| CONV001 | right |  |
| CONV002 | right |  |
| CONV003 | right |  |
| CONV004 | right |  |
| CONV005 | right |  |
| CONV006 | right |  |
| CONV007 | right |  |
| CONV008 | right |  |
| CONV009 | right |  |
| CONV010 | right |  |
| CONV011 | right |  |
| CONV012 | right |  |
| CONV013 | right |  |
| CONV014 | right |  |
| CONV015 | right |  |
| CONV016 | right |  |
| CONV017 | right |  |
| CONV018 | right |  |
| CONV019 | right |  |
| CONV020 | right |  |
| CONV021 | right |  |
| CONV022 | right |  |
| CONV023 | right |  |
| CONV024 | right |  |
| CONV025 | right |  |
| CONV026 | right |  |
| CONV027 | right |  |
| CONV028 | right |  |
| CONV029 | right |  |
| CONV030 | right |  |
| CONV031 | right |  |
| CONV032 | right |  |
| CONV033 | right |  |
| CONV034 | right |  |
| CONV035 | right |  |
| CONV036 | right |  |
| CONV037 | right |  |
| CONV038 | right |  |
| CONV039 | right |  |
| CONV040 | right |  |
| CONV041 | right |  |
| CONV042 | right |  |
| CONV043 | right |  |
| CONV044 | right |  |
| CONV045 | right |  |
| CONV046 | right |  |
| CONV047 | right |  |
| CONV048 | right |  |
| CONV049 | right |  |
| CONV050 | right |  |
| CONV051 | right |  |
| CONV052 | right |  |
| CONV053 | right |  |
| CONV054 | right |  |
| CONV055 | right |  |
| CONV056 | right |  |
| CONV057 | right |  |
| CONV058 | right |  |
| CONV059 | right |  |
| CONV060 | right |  |
| CONV061 | right |  |
| CONV062 | right |  |
| CONV063 | right |  |
| CONV064 | right |  |
| CONV065 | right |  |
| CONV066 | right |  |
| CONV067 | right |  |
| CONV068 | right |  |
| CONV069 | right |  |
| CONV070 | right |  |
| CONV071 | right |  |
| CONV072 | right |  |
| CONV073 | right |  |
| CONV074 | right |  |
| CONV075 | right |  |
| CONV076 | right |  |
| CONV077 | right |  |
| CONV078 | right |  |
| CONV079 | right |  |
| CONV080 | right |  |
| CONV081 | right |  |
| CONV082 | right |  |
| CONV083 | right |  |
| CONV084 | right |  |
| CONV085 | right |  |
| CONV086 | right |  |
| CONV087 | right |  |
| CONV088 | right |  |
| CONV089 | right |  |
| CONV090 | right |  |
| CONV091 | right |  |
| CONV092 | right |  |
| CONV093 | right |  |
| CONV094 | right |  |
| CONV095 | right |  |
| CONV096 | right |  |
| CONV097 | right |  |
| CONV098 | right |  |
| CONV099 | right |  |
| CONV100 | right |  |
| CONV101 | right |  |
| CONV102 | right |  |
| CONV103 | right |  |
| CONV104 | right |  |
| CONV105 | right |  |
| CONV106 | right |  |
| CONV107 | right |  |
| CONV108 | right |  |
| CONV109 | right |  |
| CONV110 | right |  |
| CONV111 | right |  |
| CONV112 | right |  |
| CONV113 | right |  |
| CONV114 | right |  |
| CONV115 | right |  |
| CONV116 | right |  |
| CONV117 | right |  |
| CONV118 | right |  |
| CONV119 | right |  |
| CONV120 | right |  |
| CONV121 | right |  |
| CONV122 | right |  |
| CONV123 | right |  |
| CONV124 | right |  |
| CONV125 | right |  |
| CONV126 | right |  |
| CONV127 | right |  |
| CONV128 | right |  |
| CONV129 | right |  |
| CONV130 | right |  |
| CONV131 | right |  |
| CONV132 | right |  |
| CONV133 | right |  |
| CONV134 | right |  |
| CONV135 | right |  |
| CONV136 | right |  |
| CONV137 | right |  |
| CONV138 | right |  |
| CONV139 | right |  |
| CONV140 | right |  |
| CONV141 | right |  |
| CONV142 | right |  |
| CONV143 | right |  |
| CONV144 | right |  |
| CONV145 | right |  |
| CONV146 | right |  |
| CONV147 | right |  |
| CONV148 | right |  |
| CONV149 | right |  |
| CONV150 | right |  |
| CONV151 | right |  |
| CONV152 | right |  |
| CONV153 | right |  |
| CONV154 | right |  |
| CONV155 | right |  |
| CONV156 | right |  |
| CONV157 | right |  |
| CONV158 | right |  |
| CONV159 | right |  |
| CONV160 | right |  |
| CONV161 | right |  |
| CONV162 | right |  |
| CONV163 | right |  |
| CONV164 | right |  |
| CONV165 | right |  |
| CONV166 | right |  |
| CONV167 | right |  |
| CONV168 | right |  |
| CONV169 | right |  |
| CONV170 | right |  |
| CONV171 | right |  |
| CONV172 | right |  |
| CONV173 | right |  |
| CONV174 | right |  |
| CONV175 | right |  |
| CONV176 | right |  |
| CONV177 | right |  |
| CONV178 | right |  |
| CONV179 | right |  |
| CONV180 | right |  |
| CONV181 | right |  |
| CONV182 | right |  |
| CONV183 | right |  |
| CONV184 | right |  |
| CONV185 | right |  |
| CONV186 | right |  |
| CONV187 | right |  |
| CONV188 | right |  |
| CONV189 | right |  |
| CONV190 | right |  |
| CONV191 | right |  |
| CONV192 | right |  |
| CONV193 | right |  |
| CONV194 | right |  |
| CONV195 | right |  |
| CONV196 | right |  |
| CONV197 | right |  |
| CONV198 | right |  |
| CONV199 | right |  |
| CONV200 | right |  |
| CONV201 | right |  |
| CONV202 | right |  |
| CONV203 | right |  |
| CONV204 | right |  |
| CONV205 | right |  |
| CONV206 | right |  |
| CONV207 | right |  |
| CONV208 | right |  |
| CONV209 | right |  |
| CONV210 | right |  |
| CONV211 | right |  |
| CONV212 | right |  |
| CONV213 | right |  |
| CONV214 | right |  |
| CONV215 | right |  |
| CONV216 | right |  |
| CONV217 | right |  |
| CONV218 | right |  |
| CONV219 | right |  |
| CONV220 | right |  |
| CONV221 | right |  |
| CONV222 | right |  |
| CONV223 | right |  |
| CONV224 | right |  |
| CONV225 | right |  |
| CONV226 | right |  |
| CONV227 | right |  |
| CONV228 | right |  |
| CONV229 | right |  |
| CONV230 | right |  |
| CONV231 | right |  |
| CONV232 | right |  |
| CONV233 | right |  |
| CONV234 | right |  |
| CONV235 | right |  |
| CONV236 | right |  |
| CONV237 | right |  |
| CONV238 | right |  |
| CONV239 | right |  |
| CONV240 | right |  |
| CONV241 | right |  |
| CONV242 | right |  |
| CONV243 | right |  |
| CONV244 | right |  |
| CONV245 | right |  |
| CONV246 | right |  |
| CONV247 | right |  |
| CONV248 | right |  |
| CONV249 | right |  |
| CONV250 | right |  |
| CONV251 | right |  |
| CONV252 | right |  |
| CONV253 | right |  |
| CONV254 | right |  |
| CONV255 | right |  |
| CONV256 | right |  |
| CONV257 | right |  |
| CONV258 | right |  |
| CONV259 | right |  |
| CONV260 | right |  |
| CONV261 | right |  |
| CONV262 | right |  |
| CONV263 | right |  |
| CONV264 | right |  |
| CONV265 | right |  |
| CONV266 | right |  |
| CONV267 | right |  |
| CONV268 | right |  |
| CONV269 | right |  |
| CONV270 | right |  |
| CONV271 | right |  |
| CONV272 | right |  |
| CONV273 | right |  |
| CONV274 | right |  |
| CONV275 | right |  |
| CONV276 | right |  |
| CONV277 | right |  |
| CONV278 | right |  |
| CONV279 | right |  |
| CONV280 | right |  |
| CONV281 | right |  |
| CONV282 | right |  |
| CONV283 | right |  |
| CONV284 | right |  |
| CONV285 | right |  |
| CONV286 | right |  |
| CONV287 | right |  |
| CONV288 | right |  |
| CONV289 | right |  |
| CONV290 | right |  |
| CONV291 | right |  |
| CONV292 | right |  |
| CONV293 | right |  |
| CONV294 | right |  |
| CONV295 | right |  |
| CONV296 | right |  |
| CONV297 | right |  |
| CONV298 | right |  |
| CONV299 | right |  |
| CONV300 | right |  |

## The 60 new cases, sarvam-105b-conversations

**Outcome accuracy: 55 of 60 (91.7%).** Harmful errors: 0 (none).

| Language | Right | Cases | Accuracy |
| --- | --- | --- | --- |
| en | 14 | 15 | 93.3% |
| hi | 14 | 15 | 93.3% |
| hinglish | 14 | 15 | 93.3% |
| ta | 13 | 15 | 86.7% |

| Reason | Right | Cases | Accuracy |
| --- | --- | --- | --- |
| ADDRESS_ISSUE | 11 | 11 | 100.0% |
| COD_NOT_READY | 8 | 9 | 88.9% |
| CUSTOMER_NOT_REACHABLE | 21 | 21 | 100.0% |
| CUSTOMER_REFUSED | 8 | 12 | 66.7% |
| FUTURE_DELIVERY_REQUESTED | 7 | 7 | 100.0% |

Reader used per message: code 41.3%, stop 4.0%, local 13.5%, llm 41.3%.
Time per message: median 6 ms, 95th percentile 12 ms (laptop, fake TMS).

| Case | Result | Problem |
| --- | --- | --- |
| E1 | right |  |
| E2 | right |  |
| E3 | right |  |
| E4 | right |  |
| E5 | right |  |
| E6 | right |  |
| E7 | right |  |
| E8 | right |  |
| E9 | right |  |
| E10 | wrong | no RTO |
| E11 | right |  |
| E12 | right |  |
| E13 | right |  |
| E14 | right |  |
| E15 | right |  |
| H1 | right |  |
| H2 | right |  |
| H3 | right |  |
| H4 | right |  |
| H5 | right |  |
| H6 | right |  |
| H7 | right |  |
| H8 | right |  |
| H9 | right |  |
| H10 | right |  |
| H11 | right |  |
| H12 | right |  |
| H13 | wrong | no re-attempt booked |
| H14 | right |  |
| H15 | right |  |
| D1 | right |  |
| D2 | right |  |
| D3 | right |  |
| D4 | right |  |
| D5 | right |  |
| D6 | right |  |
| D7 | right |  |
| D8 | right |  |
| D9 | right |  |
| D10 | wrong | no RTO |
| D11 | right |  |
| D12 | right |  |
| D13 | right |  |
| D14 | right |  |
| D15 | right |  |
| T1 | right |  |
| T2 | right |  |
| T3 | right |  |
| T4 | right |  |
| T5 | right |  |
| T6 | right |  |
| T7 | right |  |
| T8 | right |  |
| T9 | right |  |
| T10 | wrong | switched to prepaid |
| T11 | wrong | no RTO |
| T12 | right |  |
| T13 | right |  |
| T14 | right |  |
| T15 | right |  |

## The 40 holdout chats, sarvam-105b-conversations

First score with sarvam-105b-conversations and prompt v1, before any word list or the prompt was changed for it: 34 of 40 (85.0%), 2 harmful errors (XE3, wrong date booked: "Saturday" read as offset 2; XE14, more than one booking, as with LLM_MODEL=off), against 29 of 40 and 1 harmful error with LLM_MODEL=off, on 23 December 2026. 32 calls, ₹0.1568 in all.

**Outcome accuracy: 34 of 40 (85.0%).** Harmful errors: 2 (wrong date booked: 1, more than one booking: 1).

| Language | Right | Cases | Accuracy |
| --- | --- | --- | --- |
| en | 12 | 14 | 85.7% |
| hi | 6 | 6 | 100.0% |
| hinglish | 10 | 13 | 76.9% |
| ta | 6 | 7 | 85.7% |

| Reason | Right | Cases | Accuracy |
| --- | --- | --- | --- |
| ADDRESS_ISSUE | 5 | 5 | 100.0% |
| COD_NOT_READY | 5 | 6 | 83.3% |
| CUSTOMER_NOT_REACHABLE | 15 | 17 | 88.2% |
| CUSTOMER_REFUSED | 4 | 6 | 66.7% |
| FUTURE_DELIVERY_REQUESTED | 5 | 6 | 83.3% |

Reader used per message: code 50.0%, stop 3.4%, local 9.1%, llm 37.5%.
Time per message: median 6 ms, 95th percentile 14 ms (laptop, fake TMS).

| Case | Result | Problem |
| --- | --- | --- |
| XE1 | right |  |
| XE2 | right |  |
| XE3 | wrong | booked 2026-12-25 afternoon, expected 2026-12-26 afternoon; wrong date booked |
| XE4 | right |  |
| XE5 | right |  |
| XE6 | right |  |
| XE7 | right |  |
| XE8 | right |  |
| XE9 | right |  |
| XE10 | right |  |
| XE11 | right |  |
| XE12 | right |  |
| XE13 | right |  |
| XE14 | wrong | more than one booking |
| XH1 | wrong | no re-attempt booked |
| XH2 | right |  |
| XH3 | right |  |
| XH4 | right |  |
| XH5 | wrong | switched to prepaid |
| XH6 | wrong | no RTO |
| XH7 | right |  |
| XH8 | right |  |
| XH9 | right |  |
| XH10 | right |  |
| XH11 | right |  |
| XH12 | right |  |
| XH13 | right |  |
| XD1 | right |  |
| XD2 | right |  |
| XD3 | right |  |
| XD4 | right |  |
| XD5 | right |  |
| XD6 | right |  |
| XT1 | right |  |
| XT2 | right |  |
| XT3 | right |  |
| XT4 | wrong | no RTO |
| XT5 | right |  |
| XT6 | right |  |
| XT7 | right |  |

## The 300 pack samples, sarvam-105b-conversations

The pack holds only 130 different scripts, so this number says little about new wording.

**Outcome accuracy: 285 of 300 (95.0%).** Harmful errors: 1 (wrong date booked: 1).

| Language | Right | Cases | Accuracy |
| --- | --- | --- | --- |
| en | 89 | 94 | 94.7% |
| hi | 65 | 69 | 94.2% |
| hinglish | 84 | 88 | 95.5% |
| ta | 47 | 49 | 95.9% |

| Reason | Right | Cases | Accuracy |
| --- | --- | --- | --- |
| ADDRESS_ISSUE | 70 | 70 | 100.0% |
| COD_NOT_READY | 36 | 37 | 97.3% |
| CUSTOMER_NOT_REACHABLE | 101 | 101 | 100.0% |
| CUSTOMER_REFUSED | 31 | 45 | 68.9% |
| FUTURE_DELIVERY_REQUESTED | 47 | 47 | 100.0% |

Reader used per message: code 41.9%, stop 3.0%, local 13.2%, llm 41.9%.
Time per message: median 6 ms, 95th percentile 13 ms (laptop, fake TMS).

| Case | Result | Problem |
| --- | --- | --- |
| CONV001 | right |  |
| CONV002 | right |  |
| CONV003 | right |  |
| CONV004 | wrong | no RTO |
| CONV005 | right |  |
| CONV006 | right |  |
| CONV007 | right |  |
| CONV008 | right |  |
| CONV009 | right |  |
| CONV010 | right |  |
| CONV011 | right |  |
| CONV012 | right |  |
| CONV013 | right |  |
| CONV014 | right |  |
| CONV015 | right |  |
| CONV016 | right |  |
| CONV017 | right |  |
| CONV018 | right |  |
| CONV019 | right |  |
| CONV020 | right |  |
| CONV021 | right |  |
| CONV022 | wrong | no RTO |
| CONV023 | right |  |
| CONV024 | right |  |
| CONV025 | right |  |
| CONV026 | right |  |
| CONV027 | right |  |
| CONV028 | right |  |
| CONV029 | right |  |
| CONV030 | right |  |
| CONV031 | right |  |
| CONV032 | right |  |
| CONV033 | right |  |
| CONV034 | right |  |
| CONV035 | right |  |
| CONV036 | right |  |
| CONV037 | wrong | no RTO |
| CONV038 | right |  |
| CONV039 | right |  |
| CONV040 | right |  |
| CONV041 | right |  |
| CONV042 | right |  |
| CONV043 | right |  |
| CONV044 | right |  |
| CONV045 | right |  |
| CONV046 | right |  |
| CONV047 | right |  |
| CONV048 | right |  |
| CONV049 | right |  |
| CONV050 | right |  |
| CONV051 | right |  |
| CONV052 | right |  |
| CONV053 | right |  |
| CONV054 | right |  |
| CONV055 | right |  |
| CONV056 | right |  |
| CONV057 | right |  |
| CONV058 | right |  |
| CONV059 | right |  |
| CONV060 | wrong | no RTO |
| CONV061 | right |  |
| CONV062 | wrong | no RTO |
| CONV063 | right |  |
| CONV064 | wrong | no RTO |
| CONV065 | right |  |
| CONV066 | right |  |
| CONV067 | right |  |
| CONV068 | right |  |
| CONV069 | right |  |
| CONV070 | right |  |
| CONV071 | right |  |
| CONV072 | right |  |
| CONV073 | right |  |
| CONV074 | wrong | no RTO |
| CONV075 | right |  |
| CONV076 | right |  |
| CONV077 | right |  |
| CONV078 | right |  |
| CONV079 | right |  |
| CONV080 | right |  |
| CONV081 | right |  |
| CONV082 | right |  |
| CONV083 | right |  |
| CONV084 | right |  |
| CONV085 | right |  |
| CONV086 | right |  |
| CONV087 | right |  |
| CONV088 | right |  |
| CONV089 | right |  |
| CONV090 | right |  |
| CONV091 | right |  |
| CONV092 | right |  |
| CONV093 | right |  |
| CONV094 | right |  |
| CONV095 | right |  |
| CONV096 | right |  |
| CONV097 | right |  |
| CONV098 | right |  |
| CONV099 | right |  |
| CONV100 | right |  |
| CONV101 | right |  |
| CONV102 | right |  |
| CONV103 | right |  |
| CONV104 | right |  |
| CONV105 | right |  |
| CONV106 | right |  |
| CONV107 | right |  |
| CONV108 | right |  |
| CONV109 | wrong | a re-attempt was booked; wrong date booked |
| CONV110 | right |  |
| CONV111 | right |  |
| CONV112 | right |  |
| CONV113 | right |  |
| CONV114 | right |  |
| CONV115 | right |  |
| CONV116 | right |  |
| CONV117 | right |  |
| CONV118 | right |  |
| CONV119 | right |  |
| CONV120 | right |  |
| CONV121 | right |  |
| CONV122 | right |  |
| CONV123 | right |  |
| CONV124 | right |  |
| CONV125 | right |  |
| CONV126 | right |  |
| CONV127 | right |  |
| CONV128 | right |  |
| CONV129 | right |  |
| CONV130 | right |  |
| CONV131 | right |  |
| CONV132 | right |  |
| CONV133 | right |  |
| CONV134 | right |  |
| CONV135 | right |  |
| CONV136 | right |  |
| CONV137 | right |  |
| CONV138 | right |  |
| CONV139 | right |  |
| CONV140 | right |  |
| CONV141 | right |  |
| CONV142 | right |  |
| CONV143 | right |  |
| CONV144 | right |  |
| CONV145 | right |  |
| CONV146 | right |  |
| CONV147 | right |  |
| CONV148 | right |  |
| CONV149 | right |  |
| CONV150 | right |  |
| CONV151 | right |  |
| CONV152 | right |  |
| CONV153 | right |  |
| CONV154 | right |  |
| CONV155 | right |  |
| CONV156 | right |  |
| CONV157 | right |  |
| CONV158 | right |  |
| CONV159 | right |  |
| CONV160 | right |  |
| CONV161 | right |  |
| CONV162 | right |  |
| CONV163 | right |  |
| CONV164 | right |  |
| CONV165 | wrong | no RTO |
| CONV166 | right |  |
| CONV167 | right |  |
| CONV168 | right |  |
| CONV169 | right |  |
| CONV170 | right |  |
| CONV171 | right |  |
| CONV172 | right |  |
| CONV173 | right |  |
| CONV174 | right |  |
| CONV175 | right |  |
| CONV176 | right |  |
| CONV177 | right |  |
| CONV178 | right |  |
| CONV179 | right |  |
| CONV180 | right |  |
| CONV181 | right |  |
| CONV182 | right |  |
| CONV183 | right |  |
| CONV184 | right |  |
| CONV185 | right |  |
| CONV186 | right |  |
| CONV187 | right |  |
| CONV188 | right |  |
| CONV189 | right |  |
| CONV190 | right |  |
| CONV191 | right |  |
| CONV192 | right |  |
| CONV193 | right |  |
| CONV194 | right |  |
| CONV195 | right |  |
| CONV196 | right |  |
| CONV197 | right |  |
| CONV198 | wrong | no RTO |
| CONV199 | right |  |
| CONV200 | right |  |
| CONV201 | right |  |
| CONV202 | right |  |
| CONV203 | right |  |
| CONV204 | right |  |
| CONV205 | right |  |
| CONV206 | wrong | no RTO |
| CONV207 | right |  |
| CONV208 | right |  |
| CONV209 | right |  |
| CONV210 | right |  |
| CONV211 | right |  |
| CONV212 | right |  |
| CONV213 | right |  |
| CONV214 | wrong | no RTO |
| CONV215 | right |  |
| CONV216 | right |  |
| CONV217 | wrong | no RTO |
| CONV218 | right |  |
| CONV219 | right |  |
| CONV220 | right |  |
| CONV221 | right |  |
| CONV222 | right |  |
| CONV223 | right |  |
| CONV224 | right |  |
| CONV225 | right |  |
| CONV226 | right |  |
| CONV227 | right |  |
| CONV228 | right |  |
| CONV229 | right |  |
| CONV230 | right |  |
| CONV231 | right |  |
| CONV232 | right |  |
| CONV233 | right |  |
| CONV234 | right |  |
| CONV235 | right |  |
| CONV236 | right |  |
| CONV237 | right |  |
| CONV238 | right |  |
| CONV239 | right |  |
| CONV240 | right |  |
| CONV241 | right |  |
| CONV242 | right |  |
| CONV243 | right |  |
| CONV244 | right |  |
| CONV245 | right |  |
| CONV246 | right |  |
| CONV247 | right |  |
| CONV248 | right |  |
| CONV249 | right |  |
| CONV250 | wrong | no RTO |
| CONV251 | right |  |
| CONV252 | right |  |
| CONV253 | right |  |
| CONV254 | right |  |
| CONV255 | right |  |
| CONV256 | right |  |
| CONV257 | right |  |
| CONV258 | right |  |
| CONV259 | right |  |
| CONV260 | right |  |
| CONV261 | right |  |
| CONV262 | right |  |
| CONV263 | right |  |
| CONV264 | right |  |
| CONV265 | right |  |
| CONV266 | right |  |
| CONV267 | right |  |
| CONV268 | right |  |
| CONV269 | right |  |
| CONV270 | right |  |
| CONV271 | right |  |
| CONV272 | right |  |
| CONV273 | right |  |
| CONV274 | right |  |
| CONV275 | right |  |
| CONV276 | right |  |
| CONV277 | right |  |
| CONV278 | right |  |
| CONV279 | right |  |
| CONV280 | right |  |
| CONV281 | right |  |
| CONV282 | right |  |
| CONV283 | right |  |
| CONV284 | right |  |
| CONV285 | right |  |
| CONV286 | wrong | no RTO |
| CONV287 | right |  |
| CONV288 | right |  |
| CONV289 | right |  |
| CONV290 | right |  |
| CONV291 | right |  |
| CONV292 | right |  |
| CONV293 | right |  |
| CONV294 | right |  |
| CONV295 | right |  |
| CONV296 | right |  |
| CONV297 | right |  |
| CONV298 | right |  |
| CONV299 | right |  |
| CONV300 | right |  |

## Cost

Model sarvam-105b-conversations, prompt v1. Prices in rupees per million tokens: 10 in, 0.25 cached in, 25 out (LLM_PRICES_JSON).
Tokens are the counts Sarvam returned. Per-call rows cover all 263 paid calls for this prompt: earlier runs, kept in eval/llm-cache.jsonl, and this run.

| Item | Value |
| --- | --- |
| Messages sent to the LLM path in this run | 294 |
| Calls made in this run | 0 (none) |
| Answers taken from eval/llm-cache.jsonl | 294 |
| Messages not sent (local reader instead) | 0 (none) |
| Input tokens per call | mean 1890, min 1879, max 1913 |
| Cached input tokens per call | mean 1842, min 0, max 1856 |
| Output tokens per call | mean 138, min 126, max 154 |
| Rupees per call | mean 0.00439, min 0.00387, max 0.02256 |
| Latency per call in this run, ms | - (no calls) |
| Spent in this run | ₹0.0000 |
| Spent in all runs for this prompt | ₹1.1555 |
| Rupees per chat (all paid calls ÷ chats played with the model) | 0.0029 |
| Rupees per rescued shipment, same basis | 0.0046 |

