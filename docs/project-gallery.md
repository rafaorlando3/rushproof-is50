# RushProof walkthrough gallery

## Monday morning panel

The recording calls open orders “baskets”. The snapshot contains **389 orders** for **787 physical baskets**. Stock on hand covers 95 orders. The figure of 366 assumes incoming lots have 60 days of shelf life at receipt.

![Monday panel with 389 open baskets, 95 complete from eligible stock, 192 held by expiry and 102 held by competition](images/monday-panel.png)

## Compare the allocation plans

**Original walkthrough · 76 s** · The original Strict plan completes 131 orders versus 126 with FEFO. Both protect the same 96 reservations. The original plan keeps 121 of the 126 FEFO promises and leaves 22 fewer component units at risk.

**Paired tour** · The [paired plan](judge-online.md#check-the-three-earlier-promises-before-choosing-131-orders) also completes 131 orders. It keeps 123 of 126 promises and leaves 48 fewer component units at risk than FEFO. Both simulations assume PART001 expires on Jan 13, 2027. SCO has not confirmed that date.

![Allocation comparison showing 126 complete orders under FEFO and 131 under RushProof with 22 fewer units at risk](images/receipt-comparison.png)

## Check the expiry boundary

At the exact shelf-life cutoff, the basket stays on hold and the previous allocation plan is preserved.

![Expiry-boundary scenario marked blocked with the prior plan kept and downloadable scenario evidence](images/expiry-cutoff.png)

## Paired tour

The videos show the Dec 11 interface. In this checkout, follow the [replay guide](judge-online.md). Keep Strict and 117 units. The four checks and three exceptions appear automatically. Use either link below the exceptions. You can save the receipt without opening the plan.

| Language | Inspect the orders | Save the receipt |
| --- | --- | --- |
| English | Inspect orders | Download plan receipt |
| Português | Analisar os pedidos | Baixar recibo do plano |
| Español | Analizar pedidos | Descargar comprobante |
| 简体中文 | 分析订单 | 下载方案凭证 |

**123 of 126 FEFO promises kept.** With the same 131 completed orders, two earlier promises replace two later ones. The paired plan leaves 48 fewer units at risk than FEFO.

The recordings say “baskets” when counting orders. These SRT files clarify that unit and keep the original timing. The Spanish text also clarifies that Jan 31 counts toward expiry risk. The videos use synthetic narration.

| Language | Video | Timed captions |
| --- | --- | --- |
| English | [English audio · 66 s](https://youtu.be/5Daqf0q-K04) | [English SRT](captions/paired/en.srt) |
| Português | [Áudio em português · 70 s](https://youtu.be/ZroGp7ZUj3A) | [SRT em português](captions/paired/pt-BR.srt) |
| Español | [Audio en español · 78 s](https://youtu.be/fDvHow36a7E) | [SRT en español](captions/paired/es.srt) |
| 简体中文 | [英语音频 · 66 秒](https://youtu.be/5Daqf0q-K04) | [简体中文字幕 SRT](captions/paired/zh-Hans.srt) |

## Walkthrough languages

[Original walkthrough · 76 s on YouTube](https://youtu.be/sN6hGfBTZEA). The interface language selector is the globe in the navigation. Subtitles preserve the recorded wording.

| Language | Captions | Walkthrough |
| --- | --- | --- |
| English | [SRT](captions/en.srt) | Original plan. “Baskets” refers to orders. Open the guided case, check incoming stock, then simulate the receipt and compare the two plans. |
| Português | [SRT](captions/pt-BR.srt) | Plano original. “Cestas” indica pedidos. Abra o caso guiado, confira a remessa prevista, simule o recebimento e compare os dois planos. |
| Español | [SRT](captions/es.srt) | Plan original. “Cestas” indica pedidos. Abra el caso guiado, compruebe el envío previsto, simule la recepción y compare los dos planes. |
| 简体中文 | [SRT](captions/zh-Hans.srt) | 原始方案。视频中的“订单篮”按订单计数。 打开引导案例，核对预计到货，模拟收货，再比较两种分配方案。 |
