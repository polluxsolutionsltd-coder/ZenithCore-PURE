# Load test – 2026-12-14 19:10 UTC

2000 virtual users, mean think time 8 s, 120 s ramp-up then 120 s steady (310 s in all).

**89,806 requests, 289.4 per second; 0 server errors or time-outs (0.00 %); all requests p50 1341 ms, p95 4556 ms, p99 6683 ms.**

| Action | Requests | p50 ms | p95 ms | p99 ms | max ms | Errors | Conflicts |
|---|---:|---:|---:|---:|---:|---:|---:|
| notifications | 29086 | 1219 | 1740 | 1973 | 2630 | 0 | 0 |
| doc.view | 12166 | 4177 | 6988 | 7886 | 8496 | 0 | 0 |
| doc.create | 10155 | 1260 | 1809 | 2061 | 2788 | 0 | 0 |
| doc.submit | 10155 | 1278 | 1823 | 2092 | 2794 | 0 | 17 |
| doc.list | 6784 | 1592 | 2266 | 2488 | 3212 | 0 | 0 |
| report.execution | 6084 | 1178 | 1699 | 1940 | 2630 | 0 | 0 |
| inbox | 5568 | 2318 | 3008 | 3319 | 4045 | 0 | 0 |
| doc.approve | 2297 | 1402 | 1853 | 2114 | 2725 | 0 | 0 |
| login | 2000 | 52 | 2069 | 2881 | 3528 | 0 | 0 |
| doc.approve_rto | 1721 | 1446 | 1895 | 2063 | 2287 | 0 | 890 |
| budget.lines | 1240 | 3 | 10 | 19 | 74 | 0 | 0 |
| doc.visa | 822 | 1448 | 1911 | 2099 | 2664 | 0 | 0 |
| doc.authorise | 728 | 1448 | 1840 | 2115 | 2624 | 0 | 0 |
| audit.list | 474 | 1404 | 1759 | 2029 | 2256 | 0 | 0 |
| audit.search | 456 | 1408 | 1857 | 2225 | 2506 | 0 | 0 |
| releases.position | 70 | 1578 | 2110 | 2620 | 2620 | 0 | 0 |
