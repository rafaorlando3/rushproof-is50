/* Lot selection rule example for one basket (simulation only).
   Loads /api/lot-rule-example once on first open and renders only when the raw bytes
   match the pinned SHA-256 via WebCrypto. No innerHTML, no em-dash, no semicolon in copy. */
(function () {
  "use strict";

  const ENDPOINT = "/api/lot-rule-example";
  const SHA256 = "378fca9c40789492e1d38dbcc22b0612d1b80142728f64e73f639ad079454eee";

  const COPY = {
    en: {
      summary: "Example \u00b7 Which lots fit? Stock left if late",
      loading: "Loading the lot rule example.",
      unavailable: "The lot rule example is not available right now. Nothing was changed.",
      unverified: "The lot rule example could not be verified, so it is not shown. Nothing was changed.",
      nocrypto: "This browser cannot verify the lot rule example, so it is not shown.",
      label: "FEFO simulation \u00b7 Stock \u00b7 Date and ID\n{order} \u00b7 Ship {ship}",
      strictAdvice: "Strict (>21 days) \u00b7 Lot and expiry\n{sku4} \u00b7 {lot4} \u00b7 {exp4}\n{sku7} \u00b7 {lot7} \u00b7 {exp7}",
      strictReason: "Skip lots with exactly 21 days left at shipping. This basket stays complete under either rule.",
      inclusiveSummary: "What if 21 days is enough?",
      inclusiveIntro: "Inclusive (\u226521 days) accepts both lots expiring January 1. Only the picks change for this basket.",
      cutoffItem: "{sku}: Strict picks {strict_id} ({strict_exp}). Inclusive picks {inc_id} ({inc_exp}).",
      tieSummary: "Same expiry day \u00b7 Which {sku} lot?",
      tieIntro: "Both expire on {day}. With either cutoff the tie only changes the lot for {sku} in this basket.",
      tieDay: "SCO date only \u00b7 Lower ID wins: {day_id} ({day_time}).",
      tieInstant: "CSV timestamp \u00b7 Earlier expiry wins: {inst_id} ({inst_time}).",
      tieNote: "Clock times appear only in the official CSV with no timezone stated, not from live SCO.",
      queueSummary: "Why 95 or 96?",
      queueLead: "With the same strict cutoff, the Monday panel fills 95 of 389 orders by ship date and ID. The reservation plan fills 96 by putting smaller PART001 requests first on the same day.",
      queueSwap: "Dec 17 \u00b7 Two PART001 units go to 4ffd0ee1 and b27fa38f instead of 2d98041d.",
      queueNote: "Simulation only. Keep existing reservations locked.",
      queueBack: "Back to receiving summary",
      capSummary: "How many kits fit after reserving 96 orders?",
      capLimit: "Dec 11 simulation, no shipments. Up to 61 PROD003 kits. Each kit needs 3 PART008. 185 are free. The 62nd needs 186.",
      capNote: "Hypothetical ceiling, do not add this capacity to the 96 orders or change locked reservations.",
      capDateSummary: "Why does the date matter?",
      capDateLot: "PART002 lot 1c9129bd expires 2027-01-02: Strict (>21 days) ships through Dec 11 with 1,557 left, Inclusive (\u226521 days) ships through Dec 12 with 1,556 left.",
      capDateCross: "For order 7e794f03 on Dec 12 (exact 21 days), Strict uses a19888ce (28 days) while Inclusive accepts 1c9129bd.",
      freeSummary: "PART004 \u00b7 Which lot has stock left?",
      freeDelay: "Strict simulation (>21 days). No receipts or dispatches before Dec 14. Of 96 orders, 15 are late. Of those, 12 need new lots for 22 units across 3 items.",
      freePart004: "Lot dc6f93ce has 30 units. 4 reserved, 26 free. The plan would use 16 and leave 10. No new reservations. The first two lots (50 and 60) are fully reserved.",
      boundarySummary: "Why repick 16 and not 93?",
      boundaryAction: "Keep reservations locked. Confirm cutoff rule and dispatch time.",
      boundaryGross: "2026-12-14 before reservations: strict (>21 days) has 140, inclusive (\u226521 days) has 233. Never add 93 to free stock.",
      boundaryFree: "Under strict, 114 reserved leave 26 free in dc6f93ce. Repicking 16 for 9 orders leaves 10.",
      traceSummary: "When do the 93 count and which 9 orders?",
      traceClock: "Lot 7c6c1fec (93 units) expires 2027-01-04 16:46:00, exactly 21 calendar days from 2026-12-14. By clock (>21 days on the same clock), it counts only before 16:46 on 2026-12-14 and drops at 16:46. Official CSVs have no timezone and actual dispatch time is unknown.",
      traceListTitle: "9 orders from the 96 locked reservations moving 16 PART004 units from 7c6c1fec to dc6f93ce (simulation, no receipts or dispatches):",
      traceRow: "{ship} \u00b7 {order} \u00b7 {qty}",
      caveat: "Example only. Use the confirmed pick list and check physical lots and expiry dates.",
    },
    "pt-BR": {
      summary: "Exemplo \u00b7 Quais lotes usar? Saldo ap\u00f3s atraso",
      loading: "Carregando o exemplo de regra de lote.",
      unavailable: "O exemplo de regra de lote n\u00e3o est\u00e1 dispon\u00edvel agora. Nada foi alterado.",
      unverified: "N\u00e3o foi poss\u00edvel verificar o exemplo de regra de lote, por isso ele n\u00e3o \u00e9 exibido. Nada foi alterado.",
      nocrypto: "Este navegador n\u00e3o consegue verificar o exemplo de regra de lote, por isso ele n\u00e3o \u00e9 exibido.",
      label: "Simula\u00e7\u00e3o FEFO \u00b7 Estoque \u00b7 Data e ID\n{order} \u00b7 Envio {ship}",
      strictAdvice: "Estrita (>21 dias) \u00b7 Lote e validade\n{sku4} \u00b7 {lot4} \u00b7 {exp4}\n{sku7} \u00b7 {lot7} \u00b7 {exp7}",
      strictReason: "Pule os lotes com exatos 21 dias de validade no envio. A cesta fica completa nas duas regras.",
      inclusiveSummary: "E se 21 dias bastarem?",
      inclusiveIntro: "A regra inclusiva (\u226521 dias) aceita os dois lotes que vencem em 1\u00ba de janeiro. Nesta cesta, muda s\u00f3 a separa\u00e7\u00e3o.",
      cutoffItem: "{sku}: estrita usa {strict_id} ({strict_exp}). Inclusiva usa {inc_id} ({inc_exp}).",
      tieSummary: "Mesmo vencimento \u00b7 Qual lote de {sku}?",
      tieIntro: "Os dois vencem em {day}. Com qualquer corte, o desempate muda s\u00f3 o lote de {sku} nesta cesta.",
      tieDay: "S\u00f3 a data no SCO \u00b7 Menor ID: {day_id} ({day_time}).",
      tieInstant: "Data e hora do CSV \u00b7 Vence antes: {inst_id} ({inst_time}).",
      tieNote: "Os hor\u00e1rios constam apenas nos CSV oficiais sem fuso informado, n\u00e3o v\u00eam do SCO ao vivo.",
      queueSummary: "Por que 95 ou 96?",
      queueLead: "Com a mesma regra estrita, o painel atende 95 de 389 pedidos por data de envio e ID. As reservas chegam a 96 ao priorizar quem usa menos PART001 no mesmo dia.",
      queueSwap: "17/12 \u00b7 As duas unidades de PART001 passam de 2d98041d para 4ffd0ee1 e b27fa38f.",
      queueNote: "Simula\u00e7\u00e3o. Mantenha as reservas j\u00e1 confirmadas.",
      queueBack: "Voltar ao resumo do recebimento",
      capSummary: "Quantos kits cabem ap\u00f3s reservar 96 pedidos?",
      capLimit: "Simula\u00e7\u00e3o de 11/12, sem remessas. At\u00e9 61 kits PROD003. Cada kit exige 3 PART008. H\u00e1 185 livres. O 62\u00ba exige 186.",
      capNote: "Teto hipot\u00e9tico, n\u00e3o some esta capacidade aos 96 pedidos nem altere reservas travadas.",
      capDateSummary: "Por que a data importa?",
      capDateLot: "O lote PART002 1c9129bd vence em 2027-01-02: na estrita (>21 dias) s\u00f3 sai at\u00e9 11/12 e sobram 1.557 unidades, na inclusiva (\u226521 dias) sai at\u00e9 12/12 e sobram 1.556.",
      capDateCross: "No pedido 7e794f03 em 12/12 (21 dias exatos), a estrita usa a19888ce (28 dias) e a inclusiva aceita 1c9129bd.",
      freeSummary: "PART004 \u00b7 Qual lote tem saldo?",
      freeDelay: "Simula\u00e7\u00e3o estrita (>21 dias), sem entradas ou sa\u00eddas antes de 14/12. Dos 96 pedidos, 15 atrasam. Desses, 12 precisam trocar de lote para 22 unidades de 3 itens.",
      freePart004: "Lote dc6f93ce com 30 unidades. 4 reservadas e 26 livres. O plano usaria 16 e sobrariam 10. Sem novas reservas. Os dois primeiros lotes (50 e 60) j\u00e1 est\u00e3o reservados.",
      boundarySummary: "Por que separar 16 e n\u00e3o 93?",
      boundaryAction: "Preserve as reservas. Confirme a regra e o hor\u00e1rio.",
      boundaryGross: "2026-12-14 antes das reservas: estrita (>21 dias) tem 140, inclusiva (\u226521 dias) tem 233. N\u00e3o some 93 ao saldo.",
      boundaryFree: "Na estrita, 114 reservadas deixam 26 livres em dc6f93ce. Repor 16 para 9 pedidos deixa 10.",
      traceSummary: "Quando as 93 contam e quais 9 pedidos?",
      traceClock: "O lote 7c6c1fec (93 unidades) vence em 2027-01-04 16:46:00, exatos 21 dias por data em 2026-12-14. Por rel\u00f3gio (>21 dias no mesmo rel\u00f3gio), conta s\u00f3 antes de 16:46 em 2026-12-14 e sai \u00e0s 16:46. O CSV n\u00e3o tem fuso e a hora real de expedi\u00e7\u00e3o \u00e9 desconhecida.",
      traceListTitle: "9 pedidos da fila original de 96 reservas que movem 16 PART004 de 7c6c1fec para dc6f93ce (simula\u00e7\u00e3o, sem entradas ou sa\u00eddas):",
      traceRow: "{ship} \u00b7 {order} \u00b7 {qty}",
      caveat: "Exemplo. Use a lista de separa\u00e7\u00e3o confirmada e confira lotes e validades.",
    },
    es: {
      summary: "Ejemplo \u00b7 Lotes y saldo con demora",
      loading: "Cargando el ejemplo de regla de lote.",
      unavailable: "El ejemplo de regla de lote no est\u00e1 disponible ahora. No se cambi\u00f3 nada.",
      unverified: "No se pudo verificar el ejemplo de regla de lote, por eso no se muestra. No se cambi\u00f3 nada.",
      nocrypto: "Este navegador no puede verificar el ejemplo de regla de lote, por eso no se muestra.",
      label: "Simulaci\u00f3n FEFO \u00b7 Stock \u00b7 Fecha e ID\n{order} \u00b7 Env\u00edo {ship}",
      strictAdvice: "Estricta (>21 d\u00edas) \u00b7 Lote y caducidad\n{sku4} \u00b7 {lot4} \u00b7 {exp4}\n{sku7} \u00b7 {lot7} \u00b7 {exp7}",
      strictReason: "Omite los lotes con justo 21 d\u00edas al enviar. La cesta queda completa con ambas reglas.",
      inclusiveSummary: "\u00bfY si bastan 21 d\u00edas?",
      inclusiveIntro: "La regla inclusiva (\u226521 d\u00edas) admite los dos lotes que caducan el 1 de enero. En esta cesta solo cambia la selecci\u00f3n.",
      cutoffItem: "{sku}: estricta usa {strict_id} ({strict_exp}). Inclusiva usa {inc_id} ({inc_exp}).",
      tieSummary: "Mismo d\u00eda de caducidad \u00b7 \u00bfQu\u00e9 lote de {sku}?",
      tieIntro: "Ambos caducan el {day}. Con cualquier regla, el desempate solo cambia el lote de {sku} en esta cesta.",
      tieDay: "Solo fecha en SCO \u00b7 Menor ID: {day_id} ({day_time}).",
      tieInstant: "Fecha y hora del CSV \u00b7 Caduca antes: {inst_id} ({inst_time}).",
      tieNote: "Las horas aparecen solo en los CSV oficiales sin zona horaria, no vienen del SCO en vivo.",
      queueSummary: "\u00bfPor qu\u00e9 95 o 96?",
      queueLead: "Con la misma regla estricta, el panel cubre 95 de 389 pedidos por fecha de env\u00edo e ID. Las reservas cubren 96 al priorizar los que usan menos PART001 el mismo d\u00eda.",
      queueSwap: "17/12 \u00b7 Las dos unidades de PART001 pasan de 2d98041d a 4ffd0ee1 y b27fa38f.",
      queueNote: "Simulaci\u00f3n. Mant\u00e9n las reservas ya confirmadas.",
      queueBack: "Volver al resumen de recepci\u00f3n",
      capSummary: "\u00bfCu\u00e1ntos kits caben tras reservar 96 pedidos?",
      capLimit: "Simulaci\u00f3n del 11/12, sin env\u00edos. Hasta 61 kits PROD003. Cada kit pide 3 PART008. Quedan 185 libres. El 62.\u00ba exige 186.",
      capNote: "L\u00edmite hipot\u00e9tico, no sumes esta capacidad a los 96 pedidos ni cambies reservas bloqueadas.",
      capDateSummary: "\u00bfPor qu\u00e9 importa la fecha?",
      capDateLot: "El lote PART002 1c9129bd caduca el 2027-01-02: en estricta (>21 d\u00edas) sale solo hasta 11/12 con 1.557 libres, en inclusiva (\u226521 d\u00edas) hasta 12/12 con 1.556.",
      capDateCross: "En el pedido 7e794f03 del 12/12 (21 d\u00edas exactos), la estricta usa a19888ce (28 d\u00edas) y la inclusiva acepta 1c9129bd.",
      freeSummary: "PART004 \u00b7 Saldo y pedidos afectados",
      freeDelay: "Simulaci\u00f3n estricta (>21 d\u00edas), sin entradas ni salidas antes del 14/12. De 96 pedidos, 15 se retrasan. De estos, 12 requieren cambiar de lote para 22 unidades de 3 productos.",
      freePart004: "Lote dc6f93ce con 30 unidades. 4 reservadas y 26 libres. El plan usar\u00eda 16 y quedar\u00edan 10. Sin nuevas reservas. Los dos primeros lotes (50 y 60) ya est\u00e1n reservados.",
      boundarySummary: "\u00bfPor qu\u00e9 16 y no 93? \u00b7 9 pedidos",
      boundaryAction: "Preserva las reservas. Confirma la regla y el horario.",
      boundaryGross: "2026-12-14 antes de reservas: estricta (>21 d\u00edas) suma 140, inclusiva (\u226521 d\u00edas) suma 233. No sumes 93 al saldo.",
      boundaryFree: "En estricta, 114 reservadas dejan 26 libres en dc6f93ce. Reasignar 16 para 9 pedidos deja 10.",
      traceSummary: "\u00bfCu\u00e1ndo cuentan las 93 y qu\u00e9 9 pedidos?",
      traceClock: "El lote 7c6c1fec (93 unidades) caduca el 2027-01-04 16:46:00, justo 21 d\u00edas por fecha en 2026-12-14. Por reloj (>21 d\u00edas en el mismo reloj), cuenta solo antes de las 16:46 del 2026-12-14 y sale a las 16:46. El CSV no trae zona horaria y la hora real de salida es desconocida.",
      traceListTitle: "9 pedidos de las 96 reservas bloqueadas que mueven 16 PART004 de 7c6c1fec a dc6f93ce (simulaci\u00f3n, sin entradas ni salidas):",
      traceRow: "{ship} \u00b7 {order} \u00b7 {qty}",
      caveat: "Ejemplo. Usa la lista de preparaci\u00f3n confirmada y verifica lotes y caducidades.",
    },
    "zh-Hans": {
      summary: "\u793a\u4f8b \u00b7 \u6279\u6b21\u9009\u62e9\u4e0e\u5ef6\u8fdf\u540e\u4f59\u91cf",
      loading: "\u6b63\u5728\u52a0\u8f7d\u6279\u6b21\u89c4\u5219\u793a\u4f8b\u3002",
      unavailable: "\u6279\u6b21\u89c4\u5219\u793a\u4f8b\u6682\u65f6\u4e0d\u53ef\u7528\u3002\u672a\u505a\u4efb\u4f55\u66f4\u6539\u3002",
      unverified: "\u65e0\u6cd5\u9a8c\u8bc1\u6279\u6b21\u89c4\u5219\u793a\u4f8b\uff0c\u56e0\u6b64\u4e0d\u4e88\u663e\u793a\u3002\u672a\u505a\u4efb\u4f55\u66f4\u6539\u3002",
      nocrypto: "\u5f53\u524d\u6d4f\u89c8\u5668\u65e0\u6cd5\u9a8c\u8bc1\u6279\u6b21\u89c4\u5219\u793a\u4f8b\uff0c\u56e0\u6b64\u4e0d\u4e88\u663e\u793a\u3002",
      label: "\u5148\u5230\u671f\u5148\u51fa\u6a21\u62df \u00b7 \u73b0\u6709\u5e93\u5b58 \u00b7 \u6309\u65e5\u671f\u548c\u7f16\u53f7\n{order} \u00b7 \u53d1\u8d27\u65e5 {ship}",
      strictAdvice: "\u4e25\u683c\u89c4\u5219\uff08\u8d85\u8fc721\u5929\uff09\u00b7 \u6279\u6b21\u548c\u5230\u671f\u65e5\n{sku4} \u00b7 {lot4} \u00b7 {exp4}\n{sku7} \u00b7 {lot7} \u00b7 {exp7}",
      strictReason: "\u53d1\u8d27\u65f6\u6070\u597d\u526921\u5929\u7684\u6279\u6b21\u4e0d\u7b26\u5408\u4e25\u683c\u89c4\u5219\u3002\u4e24\u79cd\u89c4\u5219\u4e0b\u90fd\u80fd\u914d\u9f50\u6b64\u8ba2\u5355\u3002",
      inclusiveSummary: "\u5982\u679c\u526921\u5929\u4e5f\u53ef\u4ee5\u5462\uff1f",
      inclusiveIntro: "\u542b\u8fb9\u754c\u89c4\u5219\uff08\u81f3\u5c1121\u5929\uff09\u5141\u8bb8\u4f7f\u75281\u67081\u65e5\u5230\u671f\u7684\u4e24\u4e2a\u6279\u6b21\u3002\u672c\u8ba2\u5355\u53ea\u6539\u53d8\u9009\u53d6\u7684\u6279\u6b21\u3002",
      cutoffItem: "{sku}\uff1a\u4e25\u683c\u9009 {strict_id}\uff08{strict_exp}\uff09\u3002\u5305\u542b\u9009 {inc_id}\uff08{inc_exp}\uff09\u3002",
      tieSummary: "\u540c\u65e5\u5230\u671f \u00b7 {sku} \u9009\u54ea\u4e00\u6279\uff1f",
      tieIntro: "\u4e24\u6279\u90fd\u5728 {day} \u5230\u671f\u3002\u4e24\u79cd\u6709\u6548\u671f\u89c4\u5219\u4e0b\uff0c\u6392\u5e8f\u65b9\u5f0f\u5728\u672c\u8ba2\u5355\u4e2d\u53ea\u5f71\u54cd {sku} \u7684\u6279\u6b21\u3002",
      tieDay: "SCO \u53ea\u6709\u65e5\u671f \u00b7 \u53d6\u8f83\u5c0f\u7f16\u53f7 {day_id}\uff08{day_time}\uff09\u3002",
      tieInstant: "CSV \u65e5\u671f\u548c\u65f6\u95f4 \u00b7 \u6700\u65e9\u5230\u671f {inst_id}\uff08{inst_time}\uff09\u3002",
      tieNote: "\u65f6\u523b\u4ec5\u6765\u81ea\u5b98\u65b9 CSV \u4e14\u672a\u6807\u6ce8\u65f6\u533a\uff0c\u5e76\u975e\u6765\u81ea\u5b9e\u65f6 SCO\u3002",
      queueSummary: "\u4e3a\u4f55\u662f95\u621696\uff1f",
      queueLead: "\u540c\u6837\u91c7\u7528\u4e25\u683c\u89c4\u5219\uff0c\u6309\u53d1\u8d27\u65e5\u548c\u8ba2\u5355\u7f16\u53f7\u6392\u5e8f\uff0c\u9762\u677f\u663e\u793a389\u4efd\u8ba2\u5355\u4e2d\u53ef\u914d\u9f5095\u4efd\u3002\u540c\u4e00\u5929\u4f18\u5148\u5904\u7406\u6240\u9700PART001\u8f83\u5c11\u7684\u8ba2\u5355\uff0c\u9884\u7559\u65b9\u6848\u53ef\u914d\u9f5096\u4efd\u3002",
      queueSwap: "12\u670817\u65e5 \u00b7 \u4e24\u4ef6PART001\u4ece\u8ba2\u53552d98041d\u6539\u4e3a\u5206\u522b\u5206\u7ed94ffd0ee1\u548cb27fa38f\u3002",
      queueNote: "\u4ec5\u4f9b\u6a21\u62df\u3002\u8bf7\u4fdd\u7559\u5df2\u786e\u8ba4\u7684\u9884\u7559\u3002",
      queueBack: "\u8fd4\u56de\u6536\u8d27\u6c47\u603b",
      capSummary: "\u9884\u755996\u4efd\u8ba2\u5355\u540e\u8fd8\u80fd\u914d\u591a\u5c11\u5957\uff1f",
      capLimit: "12\u670811\u65e5\u6a21\u62df\uff0c\u65e0\u65b0\u6536\u8d27\u3002\u6700\u591a61\u5957PROD003\u3002\u6bcf\u5957\u97003\u4ef6PART008\uff0c\u73b0\u4f59185\u4ef6\uff0c\u7b2c62\u5957\u9700186\u4ef6\u3002",
      capNote: "\u4ec5\u4e3a\u5047\u8bbe\u4e0a\u9650\uff0c\u52ff\u5c06\u6b64\u4ea7\u80fd\u52a0\u523096\u4efd\u8ba2\u5355\u4e2d\uff0c\u4fdd\u6301\u9884\u7559\u9501\u5b9a\u3002",
      capDateSummary: "\u4e3a\u4f55\u65e5\u671f\u5f88\u5173\u952e\uff1f",
      capDateLot: "PART002\u6279\u6b211c9129bd\u4e8e2027-01-02\u5230\u671f\uff1a\u4e25\u683c\u89c4\u5219\uff08>21\u5929\uff09\u965012\u670811\u65e5\u53d1\u8d27\u52691557\u4ef6\uff0c\u542b\u8fb9\u754c\uff08\u226521\u5929\uff09\u53ef\u81f312\u670812\u65e5\u52691556\u4ef6\u3002",
      capDateCross: "\u8ba2\u53557e794f03\u572812\u670812\u65e5\u6070\u526921\u5929\uff0c\u4e25\u683c\u89c4\u5219\u6539\u7528a19888ce\uff0828\u5929\uff09\uff0c\u542b\u8fb9\u754c\u89c4\u5219\u63a5\u53d71c9129bd\u3002",
      freeSummary: "PART004 \u00b7 \u5ef6\u8fdf\u540e\u4f59\u91cf\u4e0e\u53d7\u5f71\u54cd\u8ba2\u5355",
      freeDelay: "\u4e25\u683c\u89c4\u5219\u6a21\u62df\uff08>21 \u5929\uff09\u300212 \u6708 14 \u65e5\u524d\u65e0\u6536\u53d1\u8d27\u300296 \u4e2a\u8ba2\u5355\u4e2d\u6709 15 \u4e2a\u5ef6\u8fdf\uff0c\u5176\u4e2d 12 \u4e2a\u8ba2\u5355\u9700\u4e3a 3 \u79cd\u5546\u54c1\u5171 22 \u4ef6\u66f4\u6362\u6279\u6b21\u3002",
      freePart004: "\u6279\u6b21 dc6f93ce \u5171 30 \u4ef6\uff0c\u5df2\u9884\u7559 4 \u4ef6\uff0c\u53ef\u7528 26 \u4ef6\u3002\u6309\u8ba1\u5212\u5c06\u7528 16 \u4ef6\uff0c\u4f59 10 \u4ef6\u3002\u4e0d\u65b0\u589e\u9884\u7559\u3002\u524d\u4e24\u4e2a\u6279\u6b21\uff0850 \u4ef6\u548c 60 \u4ef6\uff09\u5df2\u5168\u90e8\u9884\u7559\u3002",
      boundarySummary: "9\u4e2a\u8ba2\u5355\u4e3a\u4f55\u6539\u62e316\u4ef6\u800c\u975e93\u4ef6\uff1f",
      boundaryAction: "\u8bf7\u4fdd\u7559\u5df2\u9501\u5b9a\u9884\u7559\uff0c\u5148\u786e\u8ba4\u622a\u6b62\u89c4\u5219\u548c\u53d1\u8d27\u65f6\u523b\u3002",
      boundaryGross: "2026-12-14 \u9884\u7559\u524d\uff1a\u4e25\u683c\uff08>21\u5929\uff09140 \u4ef6\uff0c\u542b\u8fb9\u754c\uff08\u226521\u5929\uff09233 \u4ef6\u3002\u5207\u52ff\u5c06 93 \u4ef6\u8ba1\u5165\u4f59\u91cf\u3002",
      boundaryFree: "\u4e25\u683c\u89c4\u5219\u4e0b 114 \u4ef6\u5df2\u9884\u7559\uff0cdc6f93ce \u5269 26 \u4ef6\u53ef\u7528\u3002\u4e3a 9 \u4e2a\u8ba2\u5355\u6539\u62e3 16 \u4ef6\u540e\u5269 10 \u4ef6\u3002",
      traceSummary: "93 \u4ef6\u4f55\u65f6\u8ba1\u5165\uff0c\u6d89\u53ca\u54ea 9 \u4e2a\u8ba2\u5355\uff1f",
      traceClock: "\u6279\u6b21 7c6c1fec\uff0893 \u4ef6\uff09\u4e8e 2027-01-04 16:46:00 \u5230\u671f\uff0c\u6309 2026-12-14 \u65e5\u671f\u6070\u4e3a 21 \u5929\u3002\u6309\u540c\u4e00\u65f6\u949f\u5c0f\u65f6\u5224\u5b9a\uff08>21\u5929\uff09\u4ec5\u5728 2026-12-14 16:46 \u524d\u8ba1\u5165\uff0c16:46 \u8d77\u6392\u9664\u3002CSV \u65e0\u65f6\u533a\u4e14\u5b9e\u9645\u51fa\u5e93\u65f6\u523b\u672a\u77e5\u3002",
      traceListTitle: "96 \u4e2a\u5df2\u9501\u5b9a\u9884\u7559\u4e2d\u4ece 7c6c1fec \u8f6c\u5165 dc6f93ce \u5171 16 \u4ef6 PART004 \u7684 9 \u4e2a\u8ba2\u5355\uff08\u6a21\u62df\uff0c\u65e0\u6536\u53d1\u8d27\uff09\uff1a",
      traceRow: "{ship} \u00b7 {order} \u00b7 {qty}",
      caveat: "\u4ec5\u4e3a\u793a\u4f8b\u3002\u8bf7\u6309\u5df2\u786e\u8ba4\u7684\u62e3\u8d27\u5355\u6838\u5bf9\u5b9e\u7269\u6279\u6b21\u548c\u6709\u6548\u671f\u3002",
    },
  };

  const live = [];

  function lang() {
    const cur = globalThis.HolidayRushLanguage?.getLanguage?.();
    return Object.hasOwn(COPY, cur) ? cur : "en";
  }

  function shortId(id) {
    return String(id).slice(0, 8);
  }

  function format(key, values) {
    const table = COPY[lang()] || COPY.en;
    const template = table[key] || COPY.en[key] || "";
    if (!values) return template;
    return template.replace(/\{([A-Za-z0-9_]+)\}/g, (token, name) =>
      Object.hasOwn(values, name) ? String(values[name]) : token
    );
  }

  function say(element, key, values) {
    element.textContent = format(key, values);
    const existing = live.find((entry) => entry.element === element);
    if (existing) {
      existing.key = key;
      existing.values = values;
    } else {
      live.push({ element, key, values });
    }
    return element;
  }

  function refresh() {
    for (const entry of live) {
      entry.element.textContent = format(entry.key, entry.values);
    }
  }

  function el(doc, tag, className) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  function isLotRef(obj) {
    return (
      obj &&
      typeof obj === "object" &&
      typeof obj.id === "string" &&
      obj.id.length >= 8 &&
      typeof obj.expires === "string" &&
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(obj.expires)
    );
  }

  function validate(data) {
    if (!data || typeof data !== "object") return false;
    if (data.simulation !== true) return false;
    if (typeof data.order !== "string" || data.order.length < 8) return false;
    if (typeof data.ship !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(data.ship)) return false;
    if (typeof data.snapshot_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(data.snapshot_sha256)) return false;
    if (!Array.isArray(data.cutoff) || data.cutoff.length !== 2) return false;
    for (const row of data.cutoff) {
      if (!row || typeof row !== "object" || typeof row.sku !== "string" || !row.sku) return false;
      if (!isLotRef(row.strict) || !isLotRef(row.inclusive)) return false;
    }
    if (!data.tie || typeof data.tie !== "object" || typeof data.tie.sku !== "string" || !data.tie.sku) {
      return false;
    }
    if (!isLotRef(data.tie.day) || !isLotRef(data.tie.instant)) return false;
    return true;
  }

  async function sha256Hex(bytes) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function load(fetcher = globalThis.fetch) {
    if (typeof globalThis.crypto?.subtle?.digest !== "function") {
      return { error: "nocrypto" };
    }
    if (typeof fetcher !== "function") {
      return { error: "unavailable" };
    }
    let response;
    try {
      response = await fetcher(ENDPOINT, { credentials: "same-origin" });
    } catch {
      return { error: "unavailable" };
    }
    if (!response || !response.ok) {
      return { error: "unavailable" };
    }
    let bytes;
    try {
      bytes = await response.arrayBuffer();
    } catch {
      return { error: "unverified" };
    }
    let hex;
    try {
      hex = await sha256Hex(bytes);
    } catch {
      return { error: "nocrypto" };
    }
    if (hex !== SHA256) {
      return { error: "unverified" };
    }
    let data;
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      data = JSON.parse(text);
    } catch {
      return { error: "unverified" };
    }
    if (!validate(data)) {
      return { error: "unverified" };
    }
    return { data };
  }

  function expiryDate(ts) {
    return ts.slice(0, 10);
  }

  function shortClock(ts) {
    return ts.slice(11, 16);
  }

  // Keep the answer visible above the mobile navigation without following a reader who moved on.
  function reveal(details) {
    const doc = details.ownerDocument;
    const trigger = details.querySelector("summary");
    if (!details.open || (doc.activeElement !== trigger && doc.activeElement !== doc.body)) return;
    const rect = trigger.getBoundingClientRect();
    const bar = doc.querySelector(".rp-tabbar")?.getBoundingClientRect();
    const limit = bar?.height ? bar.top : globalThis.innerHeight;
    if (rect.bottom <= 0 || rect.top >= limit || details.getBoundingClientRect().bottom <= limit) return;
    const header = doc.querySelector(".topbar")?.getBoundingClientRect().bottom || 0;
    const offset = rect.top - Math.max(header, 0) - 8;
    if (offset > 0) globalThis.scrollBy({ top: offset, behavior: "instant" });
  }

  function render(doc, body, data, onReturn) {
    body.replaceChildren();

    const bySku = {};
    for (const row of data.cutoff) bySku[row.sku] = row;
    const p4 = bySku.PART004 || data.cutoff[0];
    const p7 = bySku.PART007 || data.cutoff[1];

    say(body.appendChild(el(doc, "p", "lot-rule-label")), "label", {
      order: shortId(data.order),
      ship: data.ship,
    });

    say(body.appendChild(el(doc, "p", "lot-rule-advice")), "strictAdvice", {
      sku4: p4.sku,
      lot4: shortId(p4.strict.id),
      exp4: expiryDate(p4.strict.expires),
      sku7: p7.sku,
      lot7: shortId(p7.strict.id),
      exp7: expiryDate(p7.strict.expires),
    });

    say(body.appendChild(el(doc, "p")), "strictReason", { ship: data.ship });

    // Detail 1: Inclusive (>=21 days) cutoff comparison (closed by default).
    const incDetails = body.appendChild(el(doc, "details", "lot-rule-sub lot-rule-inclusive"));
    say(incDetails.appendChild(el(doc, "summary")), "inclusiveSummary");
    const incBody = incDetails.appendChild(el(doc, "div", "lot-rule-sub-body"));
    say(incBody.appendChild(el(doc, "p")), "inclusiveIntro");
    const incList = incBody.appendChild(el(doc, "ul", "lot-rule-list"));
    for (const row of data.cutoff) {
      const li = incList.appendChild(el(doc, "li", "lot-rule-item"));
      const line = li.appendChild(el(doc, "span", "lot-rule-line"));
      say(line, "cutoffItem", {
        sku: row.sku,
        strict_id: shortId(row.strict.id),
        strict_exp: expiryDate(row.strict.expires),
        inc_id: shortId(row.inclusive.id),
        inc_exp: expiryDate(row.inclusive.expires),
      });
    }

    // Detail 2: Same-day tie-breaking comparison for PART006 (closed by default).
    const tieDetails = body.appendChild(el(doc, "details", "lot-rule-sub lot-rule-tie"));
    say(tieDetails.appendChild(el(doc, "summary")), "tieSummary", { sku: data.tie.sku });
    const tieBody = tieDetails.appendChild(el(doc, "div", "lot-rule-sub-body"));
    say(tieBody.appendChild(el(doc, "p")), "tieIntro", {
      sku: data.tie.sku,
      day: data.tie.day.expires.slice(0, 10),
    });
    const tieList = tieBody.appendChild(el(doc, "ul", "lot-rule-list"));
    const dayLi = tieList.appendChild(el(doc, "li", "lot-rule-item"));
    say(dayLi.appendChild(el(doc, "span", "lot-rule-line")), "tieDay", {
      day_id: shortId(data.tie.day.id),
      day_time: shortClock(data.tie.day.expires),
    });
    const instLi = tieList.appendChild(el(doc, "li", "lot-rule-item"));
    say(instLi.appendChild(el(doc, "span", "lot-rule-line")), "tieInstant", {
      inst_id: shortId(data.tie.instant.id),
      inst_time: shortClock(data.tie.instant.expires),
    });
    say(tieBody.appendChild(el(doc, "p", "lot-rule-caveat")), "tieNote");

    // Detail 3: Why 95 (date + ID) vs 96 (reservations with smaller PART001 first) (closed by default).
    const queueDetails = body.appendChild(el(doc, "details", "lot-rule-sub lot-rule-queue"));
    say(queueDetails.appendChild(el(doc, "summary")), "queueSummary");
    const queueBody = queueDetails.appendChild(el(doc, "div", "lot-rule-sub-body"));
    say(queueBody.appendChild(el(doc, "p")), "queueLead");
    say(queueBody.appendChild(el(doc, "p")), "queueSwap");
    say(queueBody.appendChild(el(doc, "p", "lot-rule-caveat")), "queueNote");
    if (typeof onReturn === "function") {
      const backBtn = queueBody.appendChild(el(doc, "button", "btn btn-secondary lot-rule-back"));
      backBtn.type = "button";
      backBtn.id = "lot-rule-queue-back";
      backBtn.style.minHeight = "44px";
      backBtn.style.maxWidth = "100%";
      backBtn.style.whiteSpace = "normal";
      backBtn.style.textAlign = "start";
      backBtn.style.justifySelf = "start";
      say(backBtn, "queueBack");
      backBtn.addEventListener("click", onReturn);
    }
    for (const sub of [incDetails, tieDetails, queueDetails]) sub.addEventListener("toggle", () => reveal(sub));

    // Detail 4: Hypothetical capacity ceiling after 96 locked reservations (independent, closed by default, preserves .lot-rule-sub count).
    const makeFold = (parent, id, className, summaryKey) => {
      const box = parent.appendChild(el(doc, "details", className));
      box.id = id;
      box.style.borderTop = "1px solid var(--border)";
      box.style.paddingTop = "0.25rem";
      box.style.minWidth = "0";
      const sum = box.appendChild(el(doc, "summary"));
      sum.style.scrollMarginBlock = "5rem";
      sum.style.cursor = "pointer";
      sum.style.minHeight = "44px";
      sum.style.display = "list-item";
      sum.style.alignContent = "center";
      sum.style.fontWeight = "600";
      sum.style.paddingBlock = "0.35rem";
      sum.style.overflowWrap = "anywhere";
      say(sum, summaryKey);
      box.addEventListener("toggle", () => reveal(box));
      return { box, body: box.appendChild(el(doc, "div", "lot-rule-sub-body")) };
    };
    const cap = makeFold(body, "lot-rule-capacity", "lot-rule-capacity", "capSummary");
    say(cap.body.appendChild(el(doc, "p")), "capLimit");
    say(cap.body.appendChild(el(doc, "p", "lot-rule-caveat")), "capNote");
    const capDate = makeFold(cap.body, "lot-rule-capacity-date", "lot-rule-capacity-date", "capDateSummary");
    say(capDate.body.appendChild(el(doc, "p")), "capDateLot");
    say(capDate.body.appendChild(el(doc, "p")), "capDateCross");

    // Detail 5: Physical eligible vs free after reservations on Dec 14 delay (sibling of cap, closed by default).
    const free = makeFold(body, "lot-rule-free", "lot-rule-free", "freeSummary");
    // Closing a long answer after scrolling can leave keyboard focus under the sticky header.
    const keepFocusVisibleOnClose = (box) => {
      box.addEventListener("toggle", () => {
        if (box.open) return;
        const trigger = box.querySelector("summary");
        if (doc.activeElement !== trigger || !trigger.matches(":focus-visible")) return;
        const top = doc.querySelector(".topbar")?.getBoundingClientRect().bottom || 0;
        const offset = trigger.getBoundingClientRect().top - Math.max(0, top) - 8;
        if (offset < 0) globalThis.scrollBy({ top: offset, behavior: "instant" });
      });
    };
    keepFocusVisibleOnClose(free.box);
    say(free.body.appendChild(el(doc, "p")), "freePart004");
    say(free.body.appendChild(el(doc, "p")), "freeDelay");

    // Detail 5a: PART004 21-day boundary (compact action + gross vs free + on-demand clock & 9-order trace).
    const boundary = makeFold(free.body, "lot-rule-boundary", "lot-rule-boundary", "boundarySummary");
    keepFocusVisibleOnClose(boundary.box);
    say(boundary.body.appendChild(el(doc, "p")), "boundaryAction");
    say(boundary.body.appendChild(el(doc, "p")), "boundaryGross");
    say(boundary.body.appendChild(el(doc, "p")), "boundaryFree");

    const trace = makeFold(boundary.body, "lot-rule-trace", "lot-rule-trace", "traceSummary");
    keepFocusVisibleOnClose(trace.box);
    say(trace.body.appendChild(el(doc, "p")), "traceClock");
    say(trace.body.appendChild(el(doc, "p", "lot-rule-caveat")), "traceListTitle");
    const traceList = trace.body.appendChild(el(doc, "ul", "lot-rule-list"));
    const traceRows = [
      ["2026-12-11", "6f495144", 1],
      ["2026-12-11", "dc6720f5", 1],
      ["2026-12-12", "0832d2ad", 1],
      ["2026-12-12", "7e794f03", 1],
      ["2026-12-12", "d94f87ad", 1],
      ["2026-12-13", "5cb194c5", 4],
      ["2026-12-13", "904abcb7", 3],
      ["2026-12-13", "d83a06f7", 3],
      ["2026-12-13", "e590e6e6", 1],
    ];
    for (const [ship, order, qty] of traceRows) {
      const li = traceList.appendChild(el(doc, "li", "lot-rule-item"));
      say(li.appendChild(el(doc, "span", "lot-rule-line")), "traceRow", { ship, order, qty });
    }

    say(body.appendChild(el(doc, "p", "lot-rule-caveat")), "caveat");
  }

  function mount(doc = globalThis.document, fetcher) {
    const host = doc?.getElementById?.("lot-rule");
    const horizon = doc?.getElementById?.("receiving-horizon");
    if (!host || !horizon) return null;

    const details = el(doc, "details", "lot-rule-choice");
    details.id = "lot-rule-choice";
    say(details.appendChild(el(doc, "summary")), "summary");
    const status = details.appendChild(el(doc, "p", "lot-rule-status"));
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    const content = details.appendChild(el(doc, "div", "lot-rule-body"));
    host.appendChild(details);

    const fallback = doc.getElementById?.("receiving-horizon-fallback") || null;
    const jumpWrap = el(doc, "p", "lot-rule-jump");
    jumpWrap.style.margin = "0.4rem 0";
    const jumpBtn = jumpWrap.appendChild(el(doc, "button", "btn btn-secondary lot-rule-shortcut"));
    jumpBtn.type = "button";
    jumpBtn.id = "lot-rule-queue-jump";
    jumpBtn.style.minHeight = "44px";
    jumpBtn.style.maxWidth = "100%";
    jumpBtn.style.whiteSpace = "normal";
    jumpBtn.style.textAlign = "start";
    say(jumpBtn, "queueSummary");

    const syncShortcut = () => {
      if (!fallback) return;
      if (horizon.hidden || host.hidden) {
        if (jumpWrap.parentNode) jumpWrap.remove();
        return;
      }
      const first = fallback.firstElementChild;
      if (!first || first === jumpWrap) {
        if (jumpWrap.parentNode) jumpWrap.remove();
        return;
      }
      if (first.nextElementSibling !== jumpWrap) {
        first.after(jumpWrap);
      }
    };

    const returnToOrigin = () => {
      syncShortcut();
      const target = jumpBtn.isConnected && !horizon.hidden
        ? jumpBtn
        : doc.getElementById?.("receiving-horizon-toggle");
      if (!target) return;
      target.focus?.();
      target.scrollIntoView?.({ block: "center", behavior: "instant" });
    };

    const sync = () => {
      host.hidden = horizon.hidden;
      syncShortcut();
    };
    sync();
    if (typeof globalThis.MutationObserver === "function") {
      new globalThis.MutationObserver(sync).observe(horizon, {
        attributes: true,
        attributeFilter: ["hidden"],
      });
      if (fallback) {
        new globalThis.MutationObserver(syncShortcut).observe(fallback, {
          childList: true,
        });
      }
    }

    let started = null;
    const ensureLoaded = () => {
      if (started) return started;
      say(status, "loading");
      started = load(fetcher).then((result) => {
        const idx = live.findIndex((entry) => entry.element === status);
        if (idx >= 0) live.splice(idx, 1);
        if (result.error) {
          say(status, result.error);
          return result;
        }
        status.textContent = "";
        render(doc, content, result.data, fallback ? returnToOrigin : null);
        return result;
      });
      return started;
    };

    let jumpNav = false;
    details.addEventListener("toggle", () => {
      const fromJump = jumpNav;
      jumpNav = false;
      if (!details.open) return;
      const position = globalThis.scrollY;
      const align = () => {
        if (!fromJump && !host.hidden && position === globalThis.scrollY) reveal(details);
      };
      ensureLoaded().then(align);
    });

    jumpBtn.addEventListener("click", () => {
      if (horizon.hidden || host.hidden) return;
      let userMoved = false;
      const onFocus = (ev) => {
        if (ev.target && ev.target !== jumpBtn) userMoved = true;
      };
      const onMove = () => {
        userMoved = true;
      };
      doc.addEventListener?.("focusin", onFocus, true);
      doc.addEventListener?.("pointerdown", onMove, true);
      doc.addEventListener?.("keydown", onMove, true);
      globalThis.addEventListener?.("wheel", onMove, { passive: true });
      globalThis.addEventListener?.("touchstart", onMove, { passive: true });
      const cleanup = () => {
        doc.removeEventListener?.("focusin", onFocus, true);
        doc.removeEventListener?.("pointerdown", onMove, true);
        doc.removeEventListener?.("keydown", onMove, true);
        globalThis.removeEventListener?.("wheel", onMove);
        globalThis.removeEventListener?.("touchstart", onMove);
      };

      jumpNav = !details.open;
      if (!details.open) details.open = true;
      const req = ensureLoaded();

      req.then((result) => {
        cleanup();
        if (horizon.hidden || host.hidden || !details.open || !horizon.open) return;
        if (result.error) {
          if (!userMoved) {
            const topSummary = details.querySelector("summary");
            topSummary?.focus?.({ preventScroll: true });
            topSummary?.scrollIntoView?.({ block: "center", behavior: "instant" });
            reveal(details);
          }
          return;
        }
        const queueDetails = content.querySelector(".lot-rule-queue");
        if (!queueDetails) return;
        queueDetails.open = true;
        if (!userMoved) {
          const queueSummary = queueDetails.querySelector("summary");
          queueSummary?.focus?.({ preventScroll: true });
          queueSummary?.scrollIntoView?.({ block: "center", behavior: "instant" });
          reveal(queueDetails);
        }
      });
    });

    doc.addEventListener?.("holidayrush:languagechange", refresh);
    globalThis.addEventListener?.("holidayrush:languagechange", refresh);
    return { details, status, content, shortcut: jumpBtn, ready: () => started };
  }

  globalThis.LotRuleExample = { validate, load, mount, format, SHA256 };
  if (globalThis.document) {
    if (globalThis.document.readyState === "loading") {
      globalThis.document.addEventListener("DOMContentLoaded", () => mount(), { once: true });
    } else {
      mount();
    }
  }
})();
