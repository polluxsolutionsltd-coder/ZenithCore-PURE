# Load test – 2026-12-14 19:04 UTC

1000 virtual users, mean think time 8 s, 90 s ramp-up then 180 s steady (329 s in all).

**85,927 requests, 261.4 per second; 0 server errors or time-outs (0.00 %); all requests p50 48 ms, p95 263 ms, p99 407 ms.**

| Action | Requests | p50 ms | p95 ms | p99 ms | max ms | Errors | Conflicts |
|---|---:|---:|---:|---:|---:|---:|---:|
| notifications | 27024 | 26 | 126 | 203 | 314 | 0 | 0 |
| doc.view | 13357 | 83 | 426 | 634 | 1150 | 0 | 0 |
| inbox | 8145 | 57 | 215 | 341 | 492 | 0 | 0 |
| doc.create | 8071 | 97 | 255 | 328 | 494 | 0 | 0 |
| doc.submit | 8071 | 117 | 281 | 349 | 539 | 0 | 27 |
| doc.list | 5397 | 31 | 163 | 257 | 377 | 0 | 0 |
| report.execution | 5121 | 24 | 127 | 199 | 384 | 0 | 0 |
| doc.approve | 3023 | 135 | 274 | 339 | 454 | 0 | 0 |
| doc.approve_rto | 2796 | 99 | 266 | 345 | 475 | 0 | 1635 |
| doc.visa | 1206 | 142 | 280 | 350 | 419 | 0 | 0 |
| doc.authorise | 1120 | 145 | 286 | 347 | 409 | 0 | 0 |
| login | 1000 | 44 | 238 | 436 | 851 | 0 | 0 |
| budget.lines | 620 | 4 | 7 | 14 | 33 | 0 | 0 |
| audit.list | 436 | 35 | 131 | 206 | 230 | 0 | 0 |
| audit.search | 419 | 41 | 131 | 204 | 263 | 0 | 0 |
| releases.position | 121 | 311 | 477 | 553 | 569 | 0 | 0 |

| National job | Seconds | Result |
|---|---:|---|
| Payroll: Ministry of Education, whole month | 7.38 | 442,518 paid, 7,502 excluded |
| Payroll: Ministry of Health, whole month | 1.68 | 120,018 paid |
| Budget execution report, whole state (Treasury HQ) | 0.61 | 48,027 lines |
| Trial balance, year to date | 1.03 |  |
| Cash statement (IPSAS cash basis) | 1.35 |  |
| Budget versus actual statement | 2.27 |  |
| Payments report, last 30 days | 1.33 | 81,919 payments |
| Audit trail integrity check, whole chain | 30.84 | valid, 4,738,456 entries |
