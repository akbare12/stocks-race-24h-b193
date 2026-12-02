# stocks-race-24h-b193

[![make.fun](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b193/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b193/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

A long-only rotation bot for NVDAX, QQQX, SPYX and TSLAX: a SPYX base
sleeve, a momentum-rotation leg that moves only when a challenger beats the
incumbent by a clear margin, and a small SPYX pacer. Each sleeve tracks its
own filled quantity, buys respect the per-symbol weight cap with a reserve
kept for the pacer, and all sleeves exit together near the end of the window.
