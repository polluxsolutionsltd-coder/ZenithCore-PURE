# Load test – 2026-12-14 18:22 UTC

500 virtual users, mean think time 8 s, 60 s ramp-up then 120 s steady (328 s in all).

**2,648 requests, 8.1 per second; 1203 server errors or time-outs (45.43 %); all requests p50 45426 ms, p95 60012 ms, p99 60297 ms.**

| Action | Requests | p50 ms | p95 ms | p99 ms | max ms | Errors | Conflicts |
|---|---:|---:|---:|---:|---:|---:|---:|
| notifications | 752 | 60001 | 60123 | 60426 | 60545 | 475 | 0 |
| login | 500 | 22759 | 42664 | 43713 | 44074 | 0 | 0 |
| budget.lines | 500 | 36792 | 60004 | 60012 | 60028 | 85 | 0 |
| doc.create | 254 | 60001 | 60012 | 60402 | 60533 | 152 | 0 |
| inbox | 169 | 60004 | 60012 | 60023 | 60070 | 169 | 0 |
| doc.list | 168 | 60004 | 60014 | 60351 | 60437 | 121 | 0 |
| report.execution | 158 | 60004 | 60020 | 60308 | 60537 | 104 | 0 |
| doc.submit | 102 | 60000 | 60011 | 60012 | 60013 | 55 | 0 |
| doc.view | 23 | 60004 | 60012 | 60013 | 60013 | 20 | 0 |
| audit.list | 13 | 60004 | 60012 | 60012 | 60012 | 13 | 0 |
| audit.search | 7 | 60004 | 60008 | 60008 | 60008 | 7 | 0 |
| releases.position | 2 | 60004 | 60004 | 60004 | 60004 | 2 | 0 |
