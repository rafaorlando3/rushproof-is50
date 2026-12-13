/* Arrival exposure example: who would depend on an uncertain arrival under each plan (simulation only).
   Loads /api/arrival-example once, on first open, and shows it only when the bytes match the pinned SHA-256.
   No innerHTML, no new window, no animation. Texts are local and follow the page language live.
   Non-ASCII text is written as \u escapes, so the file reads the same whatever charset the server declares. */
(function () {
  "use strict";

  const ENDPOINT = "/api/arrival-example";
  const SHA256 = "175d7d9b1286ebde49c6bd339dc727514980bc5bd589835239757de42905aa43";
  const PLANS = ["chronological", "pinned", "protected"];
  const METRICS = ["changed_orders", "rebound_units", "split_orders"];
  const PROOF_NAME = "rushproof-part001-simulation-" + SHA256.slice(0, 12) + ".json";
  const DOCK_ENDPOINT = "/api/dock-example";
  const DOCK_SHA256 = "1effac03ac6ecf742d72ee4e861414ab814640b28c9814087790845e8df222a9";
  const DOCK_DEFAULT_DAY = "2026-12-18";
  const DOCK_IDENTITY_ENDPOINT = "/api/dock-identity";
  const DOCK_IDENTITY_SHA256 = "a158d7686d73ddaea66c4ed8edaf283a24e8eeacb55896835468085aee228378";
  const DOCK_IDENTITY_MAX_BYTES = 65536;
  const DOCK_IDENTITY_CASES = [
    "advance|20|19|10|9", "advance|20|20|10|9", "advance|21|19|10|9", "advance|21|20|10|9",
    "wait|20|19|10|9", "wait|20|20|10|9", "wait|21|19|10|9", "wait|21|20|10|9",
  ];

  const COPY = {
    en: {
      summary: "Example: who relies on new stock?",
      loading: "Loading the example.",
      unavailable: "The example is not available right now. Nothing was changed.",
      unverified: "The example could not be verified, so it is not shown. Nothing was changed.",
      nocrypto: "This browser cannot verify the example, so it is not shown.",
      label: "Simulation with a different, hypothetical shipment.",
      recommendPinned: "Keep the same {count} recipients. Compared with FEFO, lot changes fall from {chronological} to {pinned} orders and from {chronological_units} to {pinned_units} units.",
      recommendProtected: "Suggested in this simulation: fewer changes. Against FEFO by date, {protected} original orders change lots instead of {chronological}, and {protected_units} units instead of {chronological_units}. No other order starts to depend on the arrival.",
      tradeoff: "Changing only {protected} orders ({protected_units} units) would make {orders} depend on {moved} units from this unconfirmed shipment.",
      caveat: "Verify arrival, quantity and expiry of {sku} first.",
      details: "Scenario details",
      scenario: "{qty} hypothetical {sku} units arrive before picking on {available} and expire on {expiry}. {original} of the {total} orders are original and {overdue} are already overdue. All three plans cover the same orders and keep the same daily FEFO pick, by expiry then lot.",
      strict: "Strict rule: a lot ships only with more than 21 days left on the ship date. Exactly 21 days counts only under the inclusive rule.",
      inclusive: "Inclusive rule: a lot ships with at least 21 days left on the ship date.",
      scope: "This is about {sku} lot assignments, not delays or deliveries.",
      compare: "Compare the three plans",
      exposure: "Units per order by plan",
      plan: "Plan",
      chronological: "FEFO by date",
      pinned: "Same recipients",
      protected: "Fewer changes",
      changed_orders: "Original orders that change lots",
      rebound_units: "Units that change lots",
      split_orders: "Orders split across lots",
      order: "Order",
      ship: "Ships",
      days: "Days left on the arrival lot",
      partialSummary: "What if only {units} of the {qty} units arrive, or none?",
      partialAnswer: "{orders} complete orders, keeping all {original} originals. Assumes {units} units on {available}, expiring {expiry}.",
      partialExposed: "{count} original orders would use the arrival:",
      partialMissing: "No arrival? Simulated FEFO recalculation before picking covers {replay} orders, all original. Fixed assignments cover {frozen}, only {frozen_original} original.",
      deferSummary: "Compare one deferral",
      deferAnswer: "{orders} complete orders, keeping {kept} of {original}. Order {order} would miss its {due} commitment even if stock arrives.",
      deferMissing: "If none arrive, recalculating before picking keeps {replay} orders, including {kept} originals. Fixed assignments keep {frozen}, including {frozen_original} originals.",
      partialNote: "Simulation only. {overdue} orders were already late. Counts show complete orders, regardless of timing.",
      proofLink: "Download the {units} and {qty} unit simulation proof (JSON)",
      proofNote: "PART001 only. Not a receiving record or a live SCO run. See the receiving plan download above.",
      dockSummary: "Example: how many lot swaps if PART004 arrives?",
      dockNotice: "Separate simulation (not the selection above). Confirm receipt, expiry and free stock before shipping.",
      dockDayLabel: "Availability of {sku}",
      dockGain: "Same {orders} orders and lot totals. Swaps in {original} planned: FEFO {before}, proposal {after}.",
      dockTie: "Same {orders} orders and lot totals. Tie in {original} planned: FEFO {before}, proposal {after}. No reduction.",
      dockDeadlinesOne: "In both plans, 1 recovered out of {risk_total} at risk. Review missed deadlines for {late}.",
      dockDeadlinesMany: "In both plans, {kept_count} recovered out of {risk_total} at risk. Review missed deadlines for {late}.",
      dockDeadlinesNone: "In both plans, 0 recovered out of {risk_total} at risk. Review missed deadlines for {late}.",
      dockDetailsSummary: "Scenario details and order IDs",
      dockDetailsIdsGainOne: "{total} orders = {original} planned + {rescued} recovered + {other} others. Delaying receipt can cost deadlines. Planned swaps: {changed}. Recovered: {kept}. New orders with a different lot: 1.",
      dockDetailsIdsGainMany: "{total} orders = {original} planned + {rescued} recovered + {other} others. Delaying receipt can cost deadlines. Planned swaps: {changed}. Recovered: {kept}. New orders with a different lot: {new_diff}.",
      dockDetailsIdsTie: "Planned swaps: none. Recovered: none. New orders with a different lot: 0.",
      dockHypotheses: "Two hypothetical receipts: {pqty} {psku} on {pavail} (exp. {pexp}) and {sqty} {ssku} (exp. {sexp}), strict >{days} days.",
    },
    "pt-BR": {
      summary: "Exemplo: quem depende da chegada?",
      loading: "Carregando o exemplo.",
      unavailable: "O exemplo n\u00e3o est\u00e1 dispon\u00edvel agora. Nada foi alterado.",
      unverified: "N\u00e3o foi poss\u00edvel verificar o exemplo, por isso ele n\u00e3o \u00e9 exibido. Nada foi alterado.",
      nocrypto: "Este navegador n\u00e3o consegue verificar o exemplo, por isso ele n\u00e3o \u00e9 exibido.",
      label: "Simulação com outra remessa, hipotética.",
      recommendPinned: "Mantenha os mesmos {count} destinatários. Frente ao FEFO, as trocas de lote caem de {chronological} para {pinned} pedidos e de {chronological_units} para {pinned_units} unidades.",
      recommendProtected: "Sugest\u00e3o nesta simula\u00e7\u00e3o: menos trocas. Frente ao FEFO por data, {protected} pedidos originais trocam de lote em vez de {chronological}, e {protected_units} unidades em vez de {chronological_units}. Nenhum outro pedido passa a depender da chegada.",
      tradeoff: "Com só {protected} pedidos alterados ({protected_units} unidades), {orders} passaria a depender de {moved} unidades da remessa incerta.",
      caveat: "Antes de agir, confirme a chegada, a quantidade e a validade de {sku}.",
      details: "Detalhes do cen\u00e1rio",
      scenario: "{qty} unidades hipot\u00e9ticas de {sku} chegam antes da separa\u00e7\u00e3o de {available} e vencem em {expiry}. {original} dos {total} pedidos s\u00e3o originais e {overdue} j\u00e1 est\u00e3o atrasados. Os tr\u00eas planos cobrem os mesmos pedidos e mant\u00eam a mesma separa\u00e7\u00e3o FEFO do dia, por validade e depois lote.",
      strict: "Regra estrita: um lote s\u00f3 sai com mais de 21 dias restantes na data de envio. Exatamente 21 dias s\u00f3 vale na regra inclusiva.",
      inclusive: "Regra inclusiva: um lote sai com pelo menos 21 dias restantes na data de envio.",
      scope: "Trata da atribui\u00e7\u00e3o de lotes de {sku}, n\u00e3o de atrasos ou entregas.",
      compare: "Comparar os tr\u00eas planos",
      exposure: "Unidades por pedido em cada plano",
      plan: "Plano",
      chronological: "FEFO por data",
      pinned: "Mesmos destinat\u00e1rios",
      protected: "Menos trocas",
      changed_orders: "Pedidos originais que trocam de lote",
      rebound_units: "Unidades que trocam de lote",
      split_orders: "Pedidos divididos entre lotes",
      order: "Pedido",
      ship: "Envio",
      days: "Dias restantes no lote da chegada",
      partialSummary: "Se vierem s\u00f3 {units} de {qty} ou nenhuma?",
      partialAnswer: "{orders} pedidos completos, sem adiar os {original} originais. Hip\u00f3tese de {units} unidades em {available}, v\u00e1lidas at\u00e9 {expiry}.",
      partialExposed: "A remessa atende {count} originais",
      partialMissing: "Sem remessa, o rec\u00e1lculo FEFO simulado antes da separa\u00e7\u00e3o mant\u00e9m {replay} pedidos, todos originais. Sem recalcular, ficam {frozen}, s\u00f3 {frozen_original} originais.",
      deferSummary: "Comparar com um adiamento",
      deferAnswer: "{orders} pedidos completos, mantendo {kept} dos {original} originais. O pedido {order} perderia o prazo de {due} mesmo com a remessa.",
      deferMissing: "Sem a remessa, recalcular antes de separar mant\u00e9m {replay} pedidos, com {kept} originais. Aloca\u00e7\u00f5es fixas mant\u00eam {frozen}, com {frozen_original} originais.",
      partialNote: "Simula\u00e7\u00e3o. H\u00e1 {overdue} pedidos j\u00e1 atrasados. A contagem inclui pedidos completos mesmo fora do prazo.",
      proofLink: "Baixar a prova da simula\u00e7\u00e3o de {units} e {qty} unidades (JSON)",
      proofNote: "S\u00f3 PART001. Sem recebimento real ou execu\u00e7\u00e3o do SCO ao vivo. Baixe o plano completo acima.",
      dockSummary: "Exemplo: quantas trocas de lote se PART004 chegar?",
      dockNotice: "Simula\u00e7\u00e3o separada (fora da sele\u00e7\u00e3o acima). Confirme recebimento, validade e saldo livre antes de expedir.",
      dockDayLabel: "Disponibilidade de {sku}",
      dockGain: "Mesmos {orders} pedidos e saldo por lote. Trocas nos {original} j\u00e1 planejados: FEFO {before}, proposta {after}.",
      dockTie: "Mesmos {orders} pedidos e saldo por lote. Empate nos {original} j\u00e1 planejados: FEFO {before}, proposta {after}. Sem redu\u00e7\u00e3o.",
      dockDeadlinesOne: "Ambos recuperam 1 de {risk_total} em risco. Confira os prazos perdidos de {late}.",
      dockDeadlinesMany: "Ambos recuperam {kept_count} de {risk_total} em risco. Confira os prazos perdidos de {late}.",
      dockDeadlinesNone: "Ambos recuperam 0 de {risk_total} em risco. Confira os prazos perdidos de {late}.",
      dockDetailsSummary: "Detalhes do cen\u00e1rio e IDs",
      dockDetailsIdsGainOne: "{total} pedidos = {original} planejados + {rescued} recuperado + {other} outros. Adiar o recebimento pode custar prazos. Trocas nos planejados: {changed}. Recuperados: {kept}. Novos com lote diferente: 1.",
      dockDetailsIdsGainMany: "{total} pedidos = {original} planejados + {rescued} recuperados + {other} outros. Adiar o recebimento pode custar prazos. Trocas nos planejados: {changed}. Recuperados: {kept}. Novos com lote diferente: {new_diff}.",
      dockDetailsIdsTie: "Trocas nos planejados: nenhuma. Recuperados: nenhum. Novos com lote diferente: 0.",
      dockHypotheses: "Duas remessas hipot\u00e9ticas: {pqty} {psku} em {pavail} (val. {pexp}) e {sqty} {ssku} (val. {sexp}), regra >{days} dias.",
    },
    es: {
      summary: "Ejemplo: ¿quién depende de la llegada?",
      loading: "Cargando el ejemplo.",
      unavailable: "El ejemplo no est\u00e1 disponible ahora. No se cambi\u00f3 nada.",
      unverified: "No se pudo verificar el ejemplo, por eso no se muestra. No se cambi\u00f3 nada.",
      nocrypto: "Este navegador no puede verificar el ejemplo, por eso no se muestra.",
      label: "Simulación con otro envío hipotético.",
      recommendPinned: "Mantén los mismos {count} destinatarios. Frente a FEFO, los cambios de lote bajan de {chronological} a {pinned} pedidos y de {chronological_units} a {pinned_units} unidades.",
      recommendProtected: "Sugerencia en esta simulaci\u00f3n: menos cambios. Frente a FEFO por fecha, {protected} pedidos originales cambian de lote en lugar de {chronological}, y {protected_units} unidades en lugar de {chronological_units}. Ning\u00fan otro pedido pasa a depender de la llegada.",
      tradeoff: "Con solo {protected} pedidos modificados ({protected_units} unidades), {orders} pasaría a depender de {moved} unidades del envío sin confirmar.",
      caveat: "Primero confirma la llegada, la cantidad y la caducidad de {sku}.",
      details: "Detalles del escenario",
      scenario: "{qty} unidades hipot\u00e9ticas de {sku} llegan antes de la preparaci\u00f3n del {available} y vencen el {expiry}. {original} de los {total} pedidos son originales y {overdue} ya est\u00e1n atrasados. Los tres planes cubren los mismos pedidos y mantienen la misma preparaci\u00f3n FEFO del d\u00eda, por vencimiento y luego lote.",
      strict: "Regla estricta: un lote sale solo con m\u00e1s de 21 d\u00edas restantes en la fecha de env\u00edo. Exactamente 21 d\u00edas vale solo con la regla inclusiva.",
      inclusive: "Regla inclusiva: un lote sale con al menos 21 d\u00edas restantes en la fecha de env\u00edo.",
      scope: "Trata de la asignaci\u00f3n de lotes de {sku}, no de retrasos ni entregas.",
      compare: "Comparar los tres planes",
      exposure: "Unidades por pedido en cada plan",
      plan: "Plan",
      chronological: "FEFO por fecha",
      pinned: "Mismos destinatarios",
      protected: "Menos cambios",
      changed_orders: "Pedidos originales que cambian de lote",
      rebound_units: "Unidades que cambian de lote",
      split_orders: "Pedidos divididos entre lotes",
      order: "Pedido",
      ship: "Env\u00edo",
      days: "D\u00edas restantes del lote de la llegada",
      partialSummary: "\u00bfY si llegan {units} de {qty} o ninguna?",
      partialAnswer: "{orders} pedidos completos, sin aplazar los {original} originales. Supuesto de {units} unidades el {available}, v\u00e1lidas hasta {expiry}.",
      partialExposed: "La remesa cubre {count} originales",
      partialMissing: "Sin remesa, la simulaci\u00f3n FEFO antes de preparar conserva {replay} pedidos, todos originales. Sin recalcular quedan {frozen}, solo {frozen_original} originales.",
      deferSummary: "Comparar con un aplazamiento",
      deferAnswer: "{orders} pedidos completos, manteniendo {kept} de los {original} originales. El pedido {order} incumplir\u00eda la fecha de {due} incluso con la remesa.",
      deferMissing: "Sin la remesa, recalcular antes de preparar conserva {replay} pedidos, con {kept} originales. Las asignaciones fijas conservan {frozen}, con {frozen_original} originales.",
      partialNote: "Simulaci\u00f3n. Ya hab\u00eda {overdue} pedidos atrasados. Se cuentan los pedidos completos aunque est\u00e9n fuera de plazo.",
      proofLink: "Descargar la prueba de la simulaci\u00f3n de {units} y {qty} unidades (JSON)",
      proofNote: "Solo PART001. Sin recepci\u00f3n real ni ejecuci\u00f3n en vivo de SCO. Descargue el plan completo arriba.",
      dockSummary: "Ejemplo: \u00bfcu\u00e1ntos cambios de lote si llega PART004?",
      dockNotice: "Simulaci\u00f3n separada (fuera de la selecci\u00f3n). Confirme recepci\u00f3n, caducidad y saldo libre antes de expedir.",
      dockDayLabel: "Disponibilidad de {sku}",
      dockGain: "Mismos {orders} pedidos y saldo por lote. Cambios en {original} planeados: FEFO {before}, propuesta {after}.",
      dockTie: "Mismos {orders} pedidos y saldo por lote. Empate en {original} planeados: FEFO {before}, propuesta {after}. Sin reducci\u00f3n.",
      dockDeadlinesOne: "Ambos recuperan 1 de {risk_total} en riesgo. Revise los plazos vencidos de {late}.",
      dockDeadlinesMany: "Ambos recuperan {kept_count} de {risk_total} en riesgo. Revise los plazos vencidos de {late}.",
      dockDeadlinesNone: "Ambos recuperan 0 de {risk_total} en riesgo. Revise los plazos vencidos de {late}.",
      dockDetailsSummary: "Detalles del escenario e IDs",
      dockDetailsIdsGainOne: "{total} pedidos = {original} previstos + {rescued} recuperado + {other} adicionales. Retrasar la recepci\u00f3n pone en riesgo los plazos. Cambios planeados: {changed}. Recuperados: {kept}. Nuevos con lote distinto: 1.",
      dockDetailsIdsGainMany: "{total} pedidos = {original} previstos + {rescued} recuperados + {other} adicionales. Retrasar la recepci\u00f3n pone en riesgo los plazos. Cambios planeados: {changed}. Recuperados: {kept}. Nuevos con lote distinto: {new_diff}.",
      dockDetailsIdsTie: "Cambios planeados: ninguno. Recuperados: ninguno. Nuevos con lote distinto: 0.",
      dockHypotheses: "Dos remesas hipot\u00e9ticas: {pqty} {psku} el {pavail} (cad. {pexp}) y {sqty} {ssku} (cad. {sexp}), regla >{days} d\u00edas.",
    },
    "zh-Hans": {
      summary: "示例：哪些订单依赖新到货？",
      loading: "\u6b63\u5728\u52a0\u8f7d\u793a\u4f8b\u3002",
      unavailable: "\u793a\u4f8b\u6682\u65f6\u4e0d\u53ef\u7528\u3002\u672a\u505a\u4efb\u4f55\u66f4\u6539\u3002",
      unverified: "\u65e0\u6cd5\u9a8c\u8bc1\u793a\u4f8b\uff0c\u56e0\u6b64\u4e0d\u663e\u793a\u3002\u672a\u505a\u4efb\u4f55\u66f4\u6539\u3002",
      nocrypto: "\u6b64\u6d4f\u89c8\u5668\u65e0\u6cd5\u9a8c\u8bc1\u793a\u4f8b\uff0c\u56e0\u6b64\u4e0d\u663e\u793a\u3002",
      label: "独立模拟，使用另一批假设到货。",
      recommendPinned: "建议保留原来的 {count} 份收货订单。与 FEFO 相比，更换批次的订单从 {chronological} 单降到 {pinned} 单，涉及数量从 {chronological_units} 件降到 {pinned_units} 件。",
      recommendProtected: "\u672c\u6a21\u62df\u4e2d\u7684\u5efa\u8bae\uff1a\u66f4\u5c11\u66f4\u6362\u3002\u4e0e\u6309\u65e5\u671f FEFO \u76f8\u6bd4\uff0c\u66f4\u6362\u6279\u6b21\u7684\u539f\u6709\u8ba2\u5355\u4e3a {protected} \u4e2a\u800c\u975e {chronological} \u4e2a\uff0c\u5355\u4f4d\u4e3a {protected_units} \u4e2a\u800c\u975e {chronological_units} \u4e2a\u3002\u6ca1\u6709\u5176\u4ed6\u8ba2\u5355\u5f00\u59cb\u4f9d\u8d56\u8fd9\u6279\u5230\u8d27\u3002",
      tradeoff: "若仅调整 {protected} 单（{protected_units} 件），订单 {orders} 将依赖这批尚未确认的到货中的 {moved} 件。",
      caveat: "请先核实 {sku} 是否到货、到货数量和有效期。",
      details: "\u573a\u666f\u8be6\u60c5",
      scenario: "{qty} \u4e2a\u5047\u8bbe\u7684 {sku} \u5355\u4f4d\u5728 {available} \u62e3\u8d27\u524d\u5230\u8fbe\uff0c\u4e8e {expiry} \u5230\u671f\u3002{total} \u4e2a\u8ba2\u5355\u4e2d {original} \u4e2a\u4e3a\u539f\u6709\u8ba2\u5355\uff0c{overdue} \u4e2a\u5df2\u903e\u671f\u3002\u4e09\u4e2a\u65b9\u6848\u8986\u76d6\u76f8\u540c\u7684\u8ba2\u5355\uff0c\u5e76\u4fdd\u6301\u5f53\u5929\u76f8\u540c\u7684 FEFO \u62e3\u8d27\u987a\u5e8f\uff08\u5148\u6309\u6709\u6548\u671f\uff0c\u518d\u6309\u6279\u6b21\uff09\u3002",
      strict: "\u4e25\u683c\u89c4\u5219\uff1a\u53d1\u8d27\u65e5\u5269\u4f59\u6709\u6548\u671f\u987b\u8d85\u8fc7 21 \u5929\u3002\u6070\u597d 21 \u5929\u4ec5\u5728\u5305\u5bb9\u89c4\u5219\u4e0b\u6709\u6548\u3002",
      inclusive: "\u5305\u5bb9\u89c4\u5219\uff1a\u53d1\u8d27\u65e5\u5269\u4f59\u6709\u6548\u671f\u81f3\u5c11 21 \u5929\u5373\u53ef\u3002",
      scope: "\u6b64\u5904\u4ec5\u6d89\u53ca {sku} \u7684\u6279\u6b21\u5206\u914d\uff0c\u4e0d\u6d89\u53ca\u5ef6\u8bef\u6216\u4ea4\u4ed8\u3002",
      compare: "\u6bd4\u8f83\u4e09\u4e2a\u65b9\u6848",
      exposure: "各方案中每份订单的到货分配量",
      plan: "\u65b9\u6848",
      chronological: "\u6309\u65e5\u671f FEFO",
      pinned: "\u63a5\u6536\u65b9\u4e0d\u53d8",
      protected: "\u66f4\u5c11\u66f4\u6362",
      changed_orders: "\u66f4\u6362\u6279\u6b21\u7684\u539f\u6709\u8ba2\u5355",
      rebound_units: "\u66f4\u6362\u6279\u6b21\u7684\u5355\u4f4d",
      split_orders: "\u8de8\u6279\u6b21\u62c6\u5206\u7684\u8ba2\u5355",
      order: "\u8ba2\u5355",
      ship: "\u53d1\u8d27",
      days: "\u5230\u8d27\u6279\u6b21\u5269\u4f59\u5929\u6570",
      partialSummary: "\u5982\u679c {qty} \u4e2a\u5355\u4f4d\u53ea\u5230 {units} \u4e2a\uff0c\u6216\u4e00\u4e2a\u90fd\u6ca1\u5230\uff0c\u4f1a\u600e\u6837\uff1f",
      partialAnswer: "\u53ef\u914d\u9f50 {orders} \u5355\uff0c\u4fdd\u7559\u5168\u90e8 {original} \u4e2a\u539f\u8ba2\u5355\u3002\u5047\u8bbe {units} \u4ef6\u8d27\u7269\u4e8e {available} \u5230\u8d27\uff0c{expiry} \u5230\u671f\u3002",
      partialExposed: "{count} \u4e2a\u539f\u6709\u8ba2\u5355\u4f1a\u4f7f\u7528\u8fd9\u6279\u5230\u8d27\uff1a",
      partialMissing: "\u672a\u5230\u8d27\u65f6\uff0c\u62e3\u8d27\u524d\u6309\u5148\u5230\u671f\u5148\u51fa\uff08FEFO\uff09\u6a21\u62df\u91cd\u65b0\u5206\u914d\uff0c\u53ef\u914d\u9f50 {replay} \u5355\uff0c\u5168\u90e8\u4e3a\u539f\u8ba2\u5355\u3002\u56fa\u5b9a\u5206\u914d\u53ef\u914d\u9f50 {frozen} \u5355\uff0c\u5176\u4e2d\u4ec5 {frozen_original} \u4e2a\u539f\u8ba2\u5355\u3002",
      deferSummary: "\u5bf9\u6bd4\u63a8\u8fdf\u4e00\u5355\u7684\u65b9\u6848",
      deferAnswer: "\u53ef\u914d\u9f50 {orders} \u5355\uff0c\u539f\u6709 {original} \u5355\u4fdd\u7559 {kept} \u5355\u3002\u5373\u4f7f\u5230\u8d27\uff0c\u8ba2\u5355 {order} \u4ecd\u5c06\u9519\u8fc7 {due} \u7684\u627f\u8bfa\u65e5\u671f\u3002",
      deferMissing: "\u82e5\u672a\u5230\u8d27\uff0c\u62e3\u8d27\u524d\u91cd\u65b0\u5206\u914d\u53ef\u4fdd\u7559 {replay} \u5355\uff0c\u5176\u4e2d {kept} \u4e2a\u539f\u8ba2\u5355\u3002\u56fa\u5b9a\u5206\u914d\u53ef\u4fdd\u7559 {frozen} \u5355\uff0c\u5176\u4e2d {frozen_original} \u4e2a\u539f\u8ba2\u5355\u3002",
      partialNote: "\u4ec5\u4f9b\u6a21\u62df\u3002\u5df2\u6709 {overdue} \u5355\u903e\u671f\u3002\u914d\u9f50\u7684\u8ba2\u5355\u6570\u5305\u542b\u903e\u671f\u8ba2\u5355\u3002",
      proofLink: "\u4e0b\u8f7d {units} \u4ef6\u4e0e {qty} \u4ef6\u6a21\u62df\u7684\u8bc1\u660e\uff08JSON\uff09",
      proofNote: "\u4ec5\u6a21\u62df PART001\u3002\u975e\u6536\u8d27\u8bb0\u5f55\u6216 SCO \u5b9e\u65f6\u8fd0\u884c\u7ed3\u679c\u3002\u5b8c\u6574\u8ba1\u5212\u8bf7\u5728\u4e0a\u65b9\u4e0b\u8f7d\u3002",
      dockSummary: "\u793a\u4f8b\uff1aPART004 \u5230\u8d27\u540e\u9700\u6362\u51e0\u5355\u6279\u6b21\uff1f",
      dockNotice: "\u72ec\u7acb\u6a21\u62df\uff08\u4e0e\u4e0a\u65b9\u9009\u9879\u65e0\u5173\uff09\u3002\u53d1\u8d27\u524d\u8bf7\u786e\u8ba4\u6536\u8d27\u3001\u6709\u6548\u671f\u548c\u53ef\u7528\u5e93\u5b58\u3002",
      dockDayLabel: "{sku} \u53ef\u7528\u65e5\u671f",
      dockGain: "\u76f8\u540c {orders} \u5355\u4e0e\u6279\u6b21\u4f59\u989d\u3002{original} \u5355\u539f\u8ba1\u5212\u6362\u6279\uff1aFEFO {before}\uff0c\u65b9\u6848 {after}\u3002",
      dockTie: "\u76f8\u540c {orders} \u5355\u4e0e\u6279\u6b21\u4f59\u989d\u3002{original} \u5355\u539f\u8ba1\u5212\u6301\u5e73\uff1aFEFO {before}\uff0c\u65b9\u6848 {after}\u3002\u65e0\u51cf\u5c11\u3002",
      dockDeadlinesOne: "\u4e24\u79cd\u65b9\u6848\u90fd\u633d\u56de\u4e86 {risk_total} \u4e2a\u98ce\u9669\u8ba2\u5355\u4e2d\u7684 1 \u4e2a\u3002\u8bf7\u6838\u67e5\u5df2\u903e\u671f\u7684\u8ba2\u5355 {late}\u3002",
      dockDeadlinesMany: "\u4e24\u79cd\u65b9\u6848\u90fd\u633d\u56de\u4e86 {risk_total} \u4e2a\u98ce\u9669\u8ba2\u5355\u4e2d\u7684 {kept_count} \u4e2a\u3002\u8bf7\u6838\u67e5\u5df2\u903e\u671f\u7684\u8ba2\u5355 {late}\u3002",
      dockDeadlinesNone: "\u4e24\u79cd\u65b9\u6848\u90fd\u633d\u56de\u4e86 {risk_total} \u4e2a\u98ce\u9669\u8ba2\u5355\u4e2d\u7684 0 \u4e2a\u3002\u8bf7\u6838\u67e5\u5df2\u903e\u671f\u7684\u8ba2\u5355 {late}\u3002",
      dockDetailsSummary: "\u573a\u666f\u8be6\u60c5\u4e0e\u8ba2\u5355 ID",
      dockDetailsIdsGainOne: "\u5171 {total} \u5355 = \u539f\u8ba1\u5212 {original} \u5355 + \u633d\u56de {rescued} \u5355 + \u5176\u4ed6 {other} \u5355\u3002\u63a8\u8fdf\u6536\u8d27\u53ef\u80fd\u5bfc\u81f4\u903e\u671f\u3002 \u539f\u8ba1\u5212\u6362\u6279\uff1a{changed}\u3002\u6062\u590d\uff1a{kept}\u3002\u6279\u6b21\u4e0d\u540c\u7684\u65b0\u8ba2\u5355\uff1a1\u3002",
      dockDetailsIdsGainMany: "\u5171 {total} \u5355 = \u539f\u8ba1\u5212 {original} \u5355 + \u633d\u56de {rescued} \u5355 + \u5176\u4ed6 {other} \u5355\u3002\u63a8\u8fdf\u6536\u8d27\u53ef\u80fd\u5bfc\u81f4\u903e\u671f\u3002 \u539f\u8ba1\u5212\u6362\u6279\uff1a{changed}\u3002\u6062\u590d\uff1a{kept}\u3002\u6279\u6b21\u4e0d\u540c\u7684\u65b0\u8ba2\u5355\uff1a{new_diff}\u3002",
      dockDetailsIdsTie: "\u539f\u8ba1\u5212\u6362\u6279\uff1a\u65e0\u3002\u6062\u590d\uff1a\u65e0\u3002\u6279\u6b21\u4e0d\u540c\u7684\u65b0\u8ba2\u5355\uff1a0\u3002",
      dockHypotheses: "\u4e24\u6279\u5047\u8bbe\u5230\u8d27\uff1a{pqty} {psku}\uff08{pavail}\uff0c\u5230\u671f {pexp}\uff09\u4e0e {sqty} {ssku}\uff08\u5230\u671f {sexp}\uff09\uff0c\u4e25\u683c >{days} \u5929\u3002",
    },
  };

  function language() {
    const value = globalThis.HolidayRushLanguage?.getLanguage?.();
    return Object.hasOwn(COPY, value) ? value : "en";
  }

  function day(iso) {
    try {
      return new Intl.DateTimeFormat(language(), { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" })
        .format(new Date(iso + "T00:00:00Z"));
    } catch {
      return iso;
    }
  }

  /* Values may be plain or {date: iso}; dates are formatted at render time, so a language switch re-formats them. */
  function format(key, values = {}) {
    const source = COPY[language()][key] ?? COPY.en[key];
    return source.replace(/\{([a-z_]+)\}/g, (token, name) => {
      if (!Object.hasOwn(values, name)) return token;
      const value = values[name];
      return value && typeof value === "object" && "date" in value ? day(value.date) : String(value);
    });
  }

  const isCount = (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  const isText = (value) => typeof value === "string" && value.length > 0 && value.length <= 200 && value.trim() === value;
  function isDay(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(value + "T00:00:00Z");
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }
  const exactKeys = (object, keys) => object !== null && typeof object === "object" && !Array.isArray(object)
    && Object.keys(object).length === keys.length && keys.every((key) => Object.hasOwn(object, key));

  const PLAN_KEYS = ["added", "baskets", "cents", "deferred", "exposed", "frozen_without", "orders", "original_kept",
    "replay_without", "simulation"];
  const ids = (list) => Array.isArray(list) && list.length <= 200 && list.every(isText) && new Set(list).size === list.length;

  /* Partial arrival: the protected plan (keep) and the one-deferral comparison (defer). The counts the page shows
     are checked against each other, so a well-hashed but inconsistent document is still refused. */
  function validPartial(partial, original) {
    if (!exactKeys(partial, ["defer", "deferred_due", "keep", "units", "replay_original"])) return false;
    if (!exactKeys(partial.replay_original, ["keep", "defer"])) return false;
    if (!isCount(partial.units) || partial.units > 7 || !isDay(partial.deferred_due)) return false;
    for (const name of ["keep", "defer"]) {
      const p = partial[name];
      if (!exactKeys(p, PLAN_KEYS) || p.simulation !== true) return false;
      if (!["baskets", "cents", "frozen_without", "orders", "original_kept", "replay_without"].every((k) => isCount(p[k]))) return false;
      if (![p.added, p.deferred, p.exposed].every(ids)) return false;
      if (p.exposed.some((id) => p.added.includes(id) || p.deferred.includes(id))) return false;   // exposed are originals
      if (p.orders !== p.original_kept + p.added.length || p.original_kept + p.deferred.length !== original) return false;
      if (partial.replay_original[name] !== p.original_kept) return false;
      if (p.frozen_without !== p.orders - p.exposed.length || p.replay_without > p.orders) return false;
    }
    const { keep, defer, units } = partial;
    // Both branches must use the same exposed originals for the comparison to be meaningful.
    return keep.deferred.length === 0 && defer.deferred.length === 1
      && keep.added.length === units && units > 0 && keep.replay_without === original
      && defer.orders > keep.orders && defer.replay_without >= defer.original_kept
      && keep.exposed.length > 0 && keep.exposed.length <= units
      && defer.exposed.length === keep.exposed.length && defer.exposed.every(id => keep.exposed.includes(id))
      && ![...keep.added, ...defer.added].includes(defer.deferred[0])
      && new Set([...keep.exposed, ...defer.deferred].map(id => id.slice(0, 8))).size === keep.exposed.length + 1;
  }

  /* Shape check after the digest: a well-hashed but unexpected document is still refused. */
  function validate(data) {
    if (!exactKeys(data, ["original", "overdue", "partial", "receipt", "sku", "total"])) return null;
    if (!validPartial(data.partial, data.original)) return null;
    const { receipt } = data;
    if (![data.original, data.overdue, data.total].every(isCount) || !isText(data.sku)) return null;
    if (!exactKeys(receipt, ["arrival_id", "available", "chronological", "expiry", "exposure", "pinned", "policy",
      "protected", "simulation"])) return null;
    if (receipt.simulation !== true || !isText(receipt.arrival_id) || !isDay(receipt.available)
      || !isDay(receipt.expiry) || !["strict", "inclusive"].includes(receipt.policy)) return null;
    for (const plan of PLANS) {
      if (!exactKeys(receipt[plan], METRICS) || !METRICS.every((m) => isCount(receipt[plan][m]))) return null;
    }
    if (!Array.isArray(receipt.exposure) || receipt.exposure.length === 0 || receipt.exposure.length > 50) return null;
    const seen = new Set();
    for (const row of receipt.exposure) {
      if (!exactKeys(row, ["chronological", "days_left", "id", "pinned", "protected", "ship"])) return null;
      if (!isText(row.id) || seen.has(row.id) || !isDay(row.ship) || !Number.isSafeInteger(row.days_left)) return null;
      if (!PLANS.every((plan) => isCount(row[plan]))) return null;
      seen.add(row.id);
    }
    if (data.partial.deferred_due <= receipt.available ||
        data.partial.units >= receipt.exposure.reduce((sum, row) => sum + row.chronological, 0) ||
        !data.partial.keep.exposed.every(id => seen.has(id))) return null;
    return data;
  }

  /* Everything shown is derived from the verified document; only the digest is fixed here. */
  function model(data) {
    const { receipt } = data;
    const moved = receipt.exposure.filter((row) => row.chronological === 0 && row.protected > 0);
    return {
      sku: data.sku, original: data.original, overdue: data.overdue, total: data.total, policy: receipt.policy,
      available: receipt.available, expiry: receipt.expiry,
      qty: receipt.exposure.reduce((total, row) => total + row.chronological, 0),
      plans: Object.fromEntries(PLANS.map((plan) => [plan, receipt[plan]])),
      exposure: receipt.exposure, moved,
      recommended: moved.length ? "pinned" : "protected",
      partial: data.partial,
    };
  }

  async function digest(bytes) {
    const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function load(fetcher = globalThis.fetch) {
    if (!globalThis.crypto?.subtle?.digest) return { error: "nocrypto" };
    let response;
    try {
      const signal = globalThis.AbortSignal?.timeout?.(8000);
      response = await fetcher(ENDPOINT, { signal, headers: { Accept: "application/json" }, cache: "no-store" });
    } catch {
      return { error: "unavailable" };
    }
    if (!response || !response.ok) return { error: "unavailable" };
    try {
      const bytes = await response.arrayBuffer();
      if (await digest(bytes) !== SHA256) return { error: "unverified" };
      const data = validate(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
      return data ? { data: model(data), bytes } : { error: "unverified" };
    } catch {
      return { error: "unverified" };
    }
  }

  /* Live text: each translated node (or attribute) is registered once and only its text changes with the
     language, so open sections and keyboard focus survive a language switch. */
  const live = [];
  function say(element, key, values, attribute) {
    const entry = { element, key, values, attribute };
    live.push(entry);
    write(entry);
    return element;
  }
  function write({ element, key, values, attribute }) {
    const value = format(key, values);
    if (attribute) element.setAttribute(attribute, value);
    else element.textContent = value;
  }
  function refresh() {
    for (const entry of live) write(entry);
  }

  function el(doc, tag, className) {
    const element = doc.createElement(tag);
    if (className) element.className = className;
    return element;
  }

  /* Real table semantics; on narrow screens CSS stacks each row and shows the column name from data-label,
     so no horizontal scrolling is needed at 320px. */
  function table(doc, captionKey, headKeys, rows) {
    const role = (element, name) => { element.setAttribute("role", name); return element; };
    const grid = role(el(doc, "table", "arrival-example-table"), "table");    // roles survive the narrow layout
    say(grid.appendChild(el(doc, "caption", "arrival-example-visually-hidden")), captionKey);
    const head = role(grid.appendChild(role(el(doc, "thead"), "rowgroup")).appendChild(el(doc, "tr")), "row");
    for (const key of headKeys) {
      const th = role(head.appendChild(el(doc, "th")), "columnheader");
      th.setAttribute("scope", "col");
      say(th, key);
    }
    const body = grid.appendChild(role(el(doc, "tbody"), "rowgroup"));
    for (const cells of rows) {
      const tr = role(body.appendChild(el(doc, "tr")), "row");
      cells.forEach((cell, index) => {
        const node = tr.appendChild(el(doc, index === 0 ? "th" : "td"));
        if (index === 0) {
          node.setAttribute("scope", "row");
          role(node, "rowheader");
        } else {
          role(node, "cell");
          say(node, headKeys[index], {}, "data-label");
        }
        if (cell.key) say(node, cell.key, cell.values);
        else node.textContent = cell.text;
      });
    }
    return grid;
  }

  function more(doc, box, key) {
    const section = box.appendChild(el(doc, "details", "arrival-example-more"));
    say(section.appendChild(el(doc, "summary")), key);
    return section;
  }

  function validateDock(data) {
    if (!exactKeys(data, ["days", "original", "primary", "release_allowed", "secondary", "simulation_only", "strict_days"])) return null;
    if (data.simulation_only !== true || data.release_allowed !== false || !isCount(data.original) || data.strict_days !== 21) return null;
    const { primary: pr, secondary: sec, days } = data;
    if (!exactKeys(pr, ["available_on", "expires_on", "id", "quantity", "sku"])) return null;
    if (!isDay(pr.available_on) || !isDay(pr.expires_on) || !isText(pr.id) || !isCount(pr.quantity) || pr.quantity < 1 || !isText(pr.sku)) return null;
    if (!exactKeys(sec, ["expires_on", "id", "quantity", "sku"])) return null;
    if (!isDay(sec.expires_on) || !isText(sec.id) || !isCount(sec.quantity) || sec.quantity < 1 || !isText(sec.sku)) return null;
    if (!Array.isArray(days) || days.length === 0 || days.length > 31) return null;
    const seen = new Set();
    for (const row of days) {
      if (!exactKeys(row, ["after", "before", "changed", "day", "kept", "late", "new_diff", "orders"])) return null;
      if (!isDay(row.day) || seen.has(row.day)) return null;
      if (![row.after, row.before, row.new_diff, row.orders].every(isCount)) return null;
      if (row.after > row.before || row.orders < data.original) return null;
      if (![row.changed, row.kept, row.late].every(ids) || row.changed.length !== row.after) return null;
      seen.add(row.day);
    }
    return data;
  }

  async function loadDock(fetcher = globalThis.fetch) {
    if (!globalThis.crypto?.subtle?.digest) return { error: "nocrypto" };
    let response;
    try {
      const signal = globalThis.AbortSignal?.timeout?.(8000);
      response = await fetcher(DOCK_ENDPOINT, { signal, headers: { Accept: "application/json" }, cache: "no-store" });
    } catch {
      return { error: "unavailable" };
    }
    if (!response || !response.ok) return { error: "unavailable" };
    try {
      const bytes = await response.arrayBuffer();
      if (await digest(bytes) !== DOCK_SHA256) return { error: "unverified" };
      const data = validateDock(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
      return data ? { data } : { error: "unverified" };
    } catch {
      return { error: "unverified" };
    }
  }

  function renderDock(doc, box, fetcher) {
    const section = box.appendChild(el(doc, "details", "arrival-example-more dock-choice"));
    section.id = "dock-choice";
    say(section.appendChild(el(doc, "summary")), "dockSummary");
    const status = section.appendChild(el(doc, "p", "arrival-example-status"));
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    const body = section.appendChild(el(doc, "div", "dock-choice-body"));

    let started = null;
    section.addEventListener("toggle", () => {
      if (!section.open || started) return;
      say(status, "loading");
      started = loadDock(fetcher).then((result) => {
        const idx = live.findIndex((entry) => entry.element === status);
        if (idx >= 0) live.splice(idx, 1);
        if (result.error) {
          say(status, result.error);
          return result;
        }
        status.textContent = "";
        const d = result.data;
        say(body.appendChild(el(doc, "p", "arrival-example-caveat")), "dockNotice");
        const field = body.appendChild(el(doc, "div", "dock-choice-field"));
        const label = field.appendChild(el(doc, "label", "dock-choice-label"));
        label.setAttribute("for", "dock-day");
        say(label, "dockDayLabel", { sku: d.secondary.sku });
        const select = field.appendChild(el(doc, "select", "dock-choice-select"));
        select.id = "dock-day";
        const byDay = new Map();
        for (const row of d.days) {
          byDay.set(row.day, row);
          const opt = select.appendChild(el(doc, "option"));
          opt.value = row.day;
          say(opt, "shipDay", { day: { date: row.day } });
        }
        select.value = byDay.has(DOCK_DEFAULT_DAY) ? DOCK_DEFAULT_DAY : d.days[0].day;

        const liveRegion = body.appendChild(el(doc, "div", "dock-choice-result"));
        liveRegion.setAttribute("aria-live", "polite");
        liveRegion.setAttribute("aria-atomic", "true");
        const advice = liveRegion.appendChild(el(doc, "p", "arrival-example-advice"));
        const deadlines = liveRegion.appendChild(el(doc, "p", "dock-choice-deadlines"));

        const extra = body.appendChild(el(doc, "details", "dock-choice-details"));
        say(extra.appendChild(el(doc, "summary")), "dockDetailsSummary");
        const extraIds = extra.appendChild(el(doc, "p"));
        say(extra.appendChild(el(doc, "p", "arrival-example-label")), "dockHypotheses", {
          pqty: d.primary.quantity, psku: d.primary.sku,
          pavail: { date: d.primary.available_on }, pexp: { date: d.primary.expires_on },
          sqty: d.secondary.quantity, ssku: d.secondary.sku, sexp: { date: d.secondary.expires_on },
          days: d.strict_days,
        });
        if (typeof globalThis.print === "function") {
          const printButton = extra.appendChild(el(doc, "button", "dock-print-action"));
          printButton.id = "dock-print";
          printButton.setAttribute("type", "button");
          say(printButton, "dockPrint");
          let printMessage = null;
          const notify = (key) => {
            if (printMessage) {
              const idx = live.findIndex((entry) => entry.element === printMessage);
              if (idx >= 0) live.splice(idx, 1);
              if (printMessage.parentNode) printMessage.parentNode.removeChild(printMessage);
              printMessage = null;
            }
            if (!key) return;
            printMessage = extra.appendChild(el(doc, "p", "dock-print-message"));
            printMessage.setAttribute("role", "status");
            say(printMessage, key);
          };
          printButton.addEventListener("click", () => printDock(doc, d, byDay.get(select.value), printButton, notify));
        }
        renderDockIdentity(doc, extra, d, fetcher);

        const adviceEntry = { element: advice, key: "dockTie", values: {}, attribute: undefined };
        const deadlineEntry = { element: deadlines, key: "dockDeadlinesNone", values: {}, attribute: undefined };
        const extraIdsEntry = { element: extraIds, key: "dockDetailsIdsTie", values: {}, attribute: undefined };
        live.push(adviceEntry, deadlineEntry, extraIdsEntry);

        const update = () => {
          const row = byDay.get(select.value) || d.days[0];
          const riskTotal = row.kept.length + row.late.length;
          if (row.after < row.before) {
            adviceEntry.key = "dockGain";
            adviceEntry.values = {
              orders: row.orders, before: row.before, after: row.after, original: d.original,
            };
            extraIdsEntry.key = row.new_diff === 1 ? "dockDetailsIdsGainOne" : "dockDetailsIdsGainMany";
            extraIdsEntry.values = {
              total: row.orders, original: d.original, rescued: row.kept.length, other: row.orders - d.original - row.kept.length,
              changed: row.changed.join(", "), kept: row.kept.join(", "), new_diff: row.new_diff,
            };
          } else {
            adviceEntry.key = "dockTie";
            adviceEntry.values = {
              orders: row.orders, before: row.before, after: row.after, original: d.original,
            };
            extraIdsEntry.key = "dockDetailsIdsTie";
            extraIdsEntry.values = {};
          }
          if (row.kept.length === 1) {
            deadlineEntry.key = "dockDeadlinesOne";
            deadlineEntry.values = { risk_total: riskTotal, late: row.late.join(", ") };
          } else if (row.kept.length > 1) {
            deadlineEntry.key = "dockDeadlinesMany";
            deadlineEntry.values = { risk_total: riskTotal, kept_count: row.kept.length, late: row.late.join(", ") };
          } else {
            deadlineEntry.key = "dockDeadlinesNone";
            deadlineEntry.values = { risk_total: riskTotal, late: row.late.join(", ") };
          }
          write(adviceEntry);
          write(deadlineEntry);
          write(extraIdsEntry);
        };
        update();
        select.addEventListener("change", update);
        return result;
      });
    });
    return { section, status, body, ready: () => started };
  }

  function render(doc, box, m, bytes, fetcher) {
    const short = (id) => id.slice(0, 8);
    const { chronological, pinned, protected: fewer } = m.plans;
    say(box.appendChild(el(doc, "p", "arrival-example-label")), "label");
    say(box.appendChild(el(doc, "p", "arrival-example-advice")), m.recommended === "pinned" ? "recommendPinned" : "recommendProtected", {
      count: m.exposure.filter(row => row.pinned > 0).length,
      pinned: pinned.changed_orders, pinned_units: pinned.rebound_units,
      protected: fewer.changed_orders, protected_units: fewer.rebound_units,
      chronological: chronological.changed_orders, chronological_units: chronological.rebound_units,
    });
    if (m.moved.length) {
      say(box.appendChild(el(doc, "p", "arrival-example-tradeoff")), "tradeoff", {
        protected: fewer.changed_orders, protected_units: fewer.rebound_units,
        moved: m.moved.reduce((total, row) => total + row.protected, 0),
        orders: m.moved.map((row) => short(row.id)).join(", "),
      });
    }
    say(box.appendChild(el(doc, "p", "arrival-example-caveat")), "caveat", { sku: m.sku });
    renderPartial(doc, box, m, bytes);

    more(doc, box, "exposure").appendChild(table(doc, "exposure", ["order", "ship", ...PLANS, "days"],
      m.exposure.map((row) => [{ text: short(row.id) }, { key: "shipDay", values: { day: { date: row.ship } } },
        ...PLANS.map((plan) => ({ text: String(row[plan]) })), { text: String(row.days_left) }])));
    const context = more(doc, box, "details");
    say(context.appendChild(el(doc, "p")), "scenario", {
      qty: m.qty, sku: m.sku, available: { date: m.available }, expiry: { date: m.expiry },
      original: m.original, total: m.total, overdue: m.overdue,
    });
    say(context.appendChild(el(doc, "p")), m.policy);
    say(context.appendChild(el(doc, "p")), "scope", { sku: m.sku });

    more(doc, box, "compare").appendChild(table(doc, "compare", ["plan", ...METRICS],
      PLANS.map((plan) => [{ key: plan }, ...METRICS.map((metric) => ({ text: String(m.plans[plan][metric]) }))])));
    renderDock(doc, box, fetcher);
  }
  for (const lang of Object.keys(COPY)) COPY[lang].shipDay = "{day}";
  /* Paper handover of the verified dock row: built only on click, printed, then removed. */
  const DOCK_PRINT_COPY = {
    en: {
      dockPrint: "Print handover sheet",
      dockPrintTitle: "Shift handover: one receiving simulation",
      dockPrintSeal: "SIMULATION ONLY. Not a receipt, an authorization or an instruction. Check the stock physically before any decision.",
      dockPrintDay: "If {sku} is available on {day}",
      dockPrintGain: "Same {orders} orders and same lot totals in both plans. Lot swaps among the {original} planned orders: FEFO {before}, proposal {after}.",
      dockPrintTie: "Same {orders} orders and same lot totals in both plans. Lot swaps among the {original} planned orders: FEFO {before}, proposal {after}. Tie.",
      dockPrintRecovered: "Recovered in both plans by the hypothetical receipt, not by the proposal: {kept}.",
      dockPrintRecoveredNone: "Recovered by the hypothetical receipt: none.",
      dockPrintSwaps: "Reservations that change lot in the proposal: {changed}.",
      dockPrintReview: "Deadlines missed in both plans, to review: {late}.",
      dockPrintReviewNone: "No missed deadline.",
      dockPrintNextGain: "Next step: after checking the stock physically, review these reservations and deadlines. Nothing is applied from this sheet.",
      dockPrintNextTie: "Next step: after checking the stock physically, review these deadlines. No reservation change is proposed. Nothing is applied from this sheet.",
      dockPrintSource: "Source: verified RushProof SCO (operator/dock-example.json), SHA-256 {sha}.",
      dockPrintNoDay: "Choose a day before printing.",
      dockPrintFailed: "Printing did not start. Nothing was changed. Try again.",
    },
    "pt-BR": {
      dockPrint: "Imprimir folha de passagem de turno",
      dockPrintTitle: "Passagem de turno: uma simula\u00e7\u00e3o de recebimento",
      dockPrintSeal: "APENAS SIMULA\u00c7\u00c3O. N\u00e3o \u00e9 recebimento, autoriza\u00e7\u00e3o nem instru\u00e7\u00e3o. Confira o estoque fisicamente antes de qualquer decis\u00e3o.",
      dockPrintDay: "Se {sku} estiver dispon\u00edvel em {day}",
      dockPrintGain: "Mesmos {orders} pedidos e mesmo saldo por lote nos dois planos. Trocas de lote entre os {original} pedidos planejados: FEFO {before}, proposta {after}.",
      dockPrintTie: "Mesmos {orders} pedidos e mesmo saldo por lote nos dois planos. Trocas de lote entre os {original} pedidos planejados: FEFO {before}, proposta {after}. Empate.",
      dockPrintRecovered: "Recuperados nos dois planos pela remessa hipot\u00e9tica, n\u00e3o pela proposta: {kept}.",
      dockPrintRecoveredNone: "Recuperados pela remessa hipot\u00e9tica: nenhum.",
      dockPrintSwaps: "Reservas que trocam de lote na proposta: {changed}.",
      dockPrintReview: "Prazos perdidos nos dois planos, a revisar: {late}.",
      dockPrintReviewNone: "Nenhum prazo perdido.",
      dockPrintNextGain: "Pr\u00f3ximo passo: depois de conferir o estoque fisicamente, revise estas reservas e prazos. Nada \u00e9 aplicado a partir desta folha.",
      dockPrintNextTie: "Pr\u00f3ximo passo: depois de conferir o estoque fisicamente, revise estes prazos. Nenhuma troca de reserva \u00e9 proposta. Nada \u00e9 aplicado a partir desta folha.",
      dockPrintSource: "Fonte: RushProof SCO (operator/dock-example.json) verificado, SHA-256 {sha}.",
      dockPrintNoDay: "Escolha um dia antes de imprimir.",
      dockPrintFailed: "A impress\u00e3o n\u00e3o come\u00e7ou. Nada foi alterado. Tente de novo.",
    },
    es: {
      dockPrint: "Imprimir hoja de relevo de turno",
      dockPrintTitle: "Relevo de turno: una simulaci\u00f3n de recepci\u00f3n",
      dockPrintSeal: "SOLO SIMULACI\u00d3N. No es una recepci\u00f3n, una autorizaci\u00f3n ni una instrucci\u00f3n. Compruebe el stock f\u00edsicamente antes de cualquier decisi\u00f3n.",
      dockPrintDay: "Si {sku} est\u00e1 disponible el {day}",
      dockPrintGain: "Mismos {orders} pedidos y mismo saldo por lote en ambos planes. Cambios de lote entre los {original} pedidos previstos: FEFO {before}, propuesta {after}.",
      dockPrintTie: "Mismos {orders} pedidos y mismo saldo por lote en ambos planes. Cambios de lote entre los {original} pedidos previstos: FEFO {before}, propuesta {after}. Empate.",
      dockPrintRecovered: "Recuperados en ambos planes por la remesa hipot\u00e9tica, no por la propuesta: {kept}.",
      dockPrintRecoveredNone: "Recuperados por la remesa hipot\u00e9tica: ninguno.",
      dockPrintSwaps: "Reservas que cambian de lote en la propuesta: {changed}.",
      dockPrintReview: "Plazos vencidos en ambos planes, para revisar: {late}.",
      dockPrintReviewNone: "Ning\u00fan plazo vencido.",
      dockPrintNextGain: "Siguiente paso: despu\u00e9s de comprobar el stock f\u00edsicamente, revise estas reservas y plazos. Nada se aplica desde esta hoja.",
      dockPrintNextTie: "Siguiente paso: despu\u00e9s de comprobar el stock f\u00edsicamente, revise estos plazos. No se propone ning\u00fan cambio de reserva. Nada se aplica desde esta hoja.",
      dockPrintSource: "Fuente: RushProof SCO (operator/dock-example.json) verificado, SHA-256 {sha}.",
      dockPrintNoDay: "Elija un d\u00eda antes de imprimir.",
      dockPrintFailed: "La impresi\u00f3n no se inici\u00f3. No se cambi\u00f3 nada. Int\u00e9ntelo de nuevo.",
    },
    "zh-Hans": {
      dockPrint: "\u6253\u5370\u4ea4\u73ed\u5355",
      dockPrintTitle: "\u4ea4\u73ed\uff1a\u4e00\u6b21\u6536\u8d27\u6a21\u62df",
      dockPrintSeal: "\u4ec5\u4e3a\u6a21\u62df\u3002\u4e0d\u662f\u6536\u8d27\u3001\u6388\u6743\u6216\u6307\u4ee4\u3002\u505a\u4efb\u4f55\u51b3\u5b9a\u524d\u8bf7\u5b9e\u5730\u6838\u5bf9\u5e93\u5b58\u3002",
      dockPrintDay: "\u82e5 {sku} \u4e8e {day} \u53ef\u7528",
      dockPrintGain: "\u4e24\u79cd\u65b9\u6848\u8ba2\u5355\u76f8\u540c\uff08{orders} \u5355\uff09\uff0c\u6279\u6b21\u4f59\u989d\u76f8\u540c\u3002{original} \u5355\u539f\u8ba1\u5212\u4e2d\u7684\u6362\u6279\uff1aFEFO {before}\uff0c\u65b9\u6848 {after}\u3002",
      dockPrintTie: "\u4e24\u79cd\u65b9\u6848\u8ba2\u5355\u76f8\u540c\uff08{orders} \u5355\uff09\uff0c\u6279\u6b21\u4f59\u989d\u76f8\u540c\u3002{original} \u5355\u539f\u8ba1\u5212\u4e2d\u7684\u6362\u6279\uff1aFEFO {before}\uff0c\u65b9\u6848 {after}\u3002\u6301\u5e73\u3002",
      dockPrintRecovered: "\u4e24\u79cd\u65b9\u6848\u90fd\u56e0\u5047\u8bbe\u5230\u8d27\uff08\u800c\u975e\u65b9\u6848\uff09\u633d\u56de\uff1a{kept}\u3002",
      dockPrintRecoveredNone: "\u56e0\u5047\u8bbe\u5230\u8d27\u633d\u56de\uff1a\u65e0\u3002",
      dockPrintSwaps: "\u65b9\u6848\u4e2d\u66f4\u6362\u6279\u6b21\u7684\u9884\u7559\uff1a{changed}\u3002",
      dockPrintReview: "\u4e24\u79cd\u65b9\u6848\u90fd\u903e\u671f\u3001\u9700\u6838\u67e5\uff1a{late}\u3002",
      dockPrintReviewNone: "\u6ca1\u6709\u903e\u671f\u3002",
      dockPrintNextGain: "\u4e0b\u4e00\u6b65\uff1a\u5b9e\u5730\u6838\u5bf9\u5e93\u5b58\u540e\uff0c\u6838\u67e5\u8fd9\u4e9b\u9884\u7559\u548c\u671f\u9650\u3002\u672c\u5355\u4e0d\u6267\u884c\u4efb\u4f55\u64cd\u4f5c\u3002",
      dockPrintNextTie: "\u4e0b\u4e00\u6b65\uff1a\u5b9e\u5730\u6838\u5bf9\u5e93\u5b58\u540e\uff0c\u6838\u67e5\u8fd9\u4e9b\u671f\u9650\u3002\u4e0d\u5efa\u8bae\u66f4\u6362\u9884\u7559\u3002\u672c\u5355\u4e0d\u6267\u884c\u4efb\u4f55\u64cd\u4f5c\u3002",
      dockPrintSource: "\u6765\u6e90\uff1a\u5df2\u9a8c\u8bc1\u7684 RushProof SCO (operator/dock-example.json)\uff0cSHA-256 {sha}\u3002",
      dockPrintNoDay: "\u6253\u5370\u524d\u8bf7\u9009\u62e9\u65e5\u671f\u3002",
      dockPrintFailed: "\u6253\u5370\u672a\u80fd\u5f00\u59cb\u3002\u672a\u505a\u4efb\u4f55\u66f4\u6539\u3002\u8bf7\u91cd\u8bd5\u3002",
    },
  };
  for (const lang of Object.keys(COPY)) Object.assign(COPY[lang], DOCK_PRINT_COPY[lang]);

  /* Fixed identity-risk comparison inside .dock-choice-details (independent of the selected dock day). */
  const DOCK_IDENTITY_COPY = {
    en: {
      dockIdSummary: "Risk check: what if PART004 slips by one day?",
      dockIdAdvice: "Without confirmation, wait. Fixed case on {decision_day}. Two simulated plans for {planned} orders each.",
      dockIdRule: "Strict >21 days: delay to {late_day} leaves {days_left} days and invalidates the receipt. Both end at {wait_orders} orders:",
      dockIdWait: "Wait: {wait_ref}/131 originals, {wait_baskets} physical baskets.",
      dockIdAdvance: "Advance: {adv_ref}/131 originals, {adv_baskets} baskets. Drops {missing}.",
      dockIdMoreSummary: "On time, inclusive rule and hypotheses",
      dockIdCompare: "Inclusive >=21 on {late_day}: waiting covers {wait_inc_orders} vs advancing {adv_inc_orders}, both keeping {wait_inc_ref}/131 originals. On time ({on_day}): both cover {wait_on_orders} ({wait_on_ref}/131 originals), advancing keeps {adv_on_fefo}/126 historical FEFO vs {wait_on_fefo}/126.",
      dockIdScope: "Separate fixed simulation, not live SCO, never dispatch. Lines closed through {closed_day} and 96 protected orders stay unchanged. Two hypotheses: {pqty} {psku} on {pavail} (exp. {pexp}) and {sqty} {ssku} on {on_day} (exp. {sexp}).",
    },
    "pt-BR": {
      dockIdSummary: "Risco de atraso: e se PART004 atrasar um dia?",
      dockIdAdvice: "Sem confirma\u00e7\u00e3o, espere. Simula\u00e7\u00e3o separada de {decision_day}. Dois planos de {planned} pedidos.",
      dockIdRule: "Regra estrita >21 dias: atraso para {late_day} deixa {days_left} dias e invalida a remessa. Ambos fecham em {wait_orders} pedidos:",
      dockIdWait: "Esperar: {wait_ref}/131 originais, {wait_baskets} cestas f\u00edsicas.",
      dockIdAdvance: "Antecipar: {adv_ref}/131 originais, {adv_baskets} cestas. Perde {missing}.",
      dockIdMoreSummary: "Em dia, regra inclusiva e hip\u00f3teses",
      dockIdCompare: "Inclusiva >=21 em {late_day}: esperar cobre {wait_inc_orders} vs antecipar {adv_inc_orders}, ambos mantendo {wait_inc_ref}/131 originais. Em dia ({on_day}): ambos cobrem {wait_on_orders} ({wait_on_ref}/131 originais), antecipar preserva {adv_on_fefo}/126 do FEFO hist\u00f3rico vs {wait_on_fefo}/126.",
      dockIdScope: "Simula\u00e7\u00e3o fixa separada, n\u00e3o \u00e9 SCO ao vivo, nunca expedir. Linhas fechadas at\u00e9 {closed_day} e 96 pedidos protegidos ficam intocados. Duas hip\u00f3teses: {pqty} {psku} em {pavail} (val. {pexp}) e {sqty} {ssku} em {on_day} (val. {sexp}).",
    },
    es: {
      dockIdSummary: "Riesgo de retraso: \u00bfy si PART004 se retrasa un d\u00eda?",
      dockIdAdvice: "Sin confirmaci\u00f3n, espere. Simulaci\u00f3n aparte del {decision_day}. Dos planes de {planned} pedidos.",
      dockIdRule: "Regla estricta >21 d\u00edas: retraso al {late_day} deja {days_left} d\u00edas e invalida la remesa. Ambos quedan en {wait_orders} pedidos:",
      dockIdWait: "Esperar: {wait_ref}/131 originales, {wait_baskets} cestas f\u00edsicas.",
      dockIdAdvance: "Anticipar: {adv_ref}/131 originales, {adv_baskets} cestas. Pierde {missing}.",
      dockIdMoreSummary: "A tiempo, regla inclusiva e hip\u00f3tesis",
      dockIdCompare: "Inclusiva >=21 el {late_day}: esperar cubre {wait_inc_orders} vs anticipar {adv_inc_orders}, ambos manteniendo {wait_inc_ref}/131 originales. A tiempo ({on_day}): ambos cubren {wait_on_orders} ({wait_on_ref}/131 originales), anticipar conserva {adv_on_fefo}/126 del FEFO hist\u00f3rico vs {wait_on_fefo}/126.",
      dockIdScope: "Simulaci\u00f3n fija separada, no es SCO en vivo, nunca expedir. L\u00edneas cerradas hasta el {closed_day} y 96 pedidos protegidos sin cambios. Dos hip\u00f3tesis: {pqty} {psku} el {pavail} (cad. {pexp}) y {sqty} {ssku} el {on_day} (cad. {sexp}).",
    },
    "zh-Hans": {
      dockIdSummary: "\u98ce\u9669\u5bf9\u6bd4\uff1a\u5982\u679c PART004 \u5ef6\u8bef\u4e00\u5929\u4f1a\u600e\u6837\uff1f",
      dockIdAdvice: "\u672a\u7ecf\u786e\u8ba4\u8bf7\u7b49\u5f85\u3002{decision_day} \u72ec\u7acb\u6a21\u62df\uff0c\u4e24\u79cd\u65b9\u6848\u5404\u6709 {planned} \u4e2a\u8ba2\u5355\u3002",
      dockIdRule: "\u4e25\u683c >21 \u5929\uff1a\u5ef6\u8bef\u81f3 {late_day} \u4ec5\u5269 {days_left} \u5929\uff0c\u8be5\u5230\u8d27\u65e0\u6548\u3002\u4e24\u8005\u5747\u4e3a {wait_orders} \u5355\uff1a",
      dockIdWait: "\u7b49\u5f85\uff1a{wait_ref}/131 \u539f\u627f\u8bfa\uff0c{wait_baskets} \u4e2a\u5b9e\u4f53\u793c\u7bee\u3002",
      dockIdAdvance: "\u63d0\u524d\uff1a{adv_ref}/131 \u539f\u627f\u8bfa\uff0c{adv_baskets} \u4e2a\u793c\u7bee\u3002\u4e22\u5931 {missing}\u3002",
      dockIdMoreSummary: "\u51c6\u65f6\u3001\u5305\u5bb9\u89c4\u5219\u4e0e\u5047\u8bbe",
      dockIdCompare: "\u5305\u5bb9 >=21 \u5929\uff08{late_day}\uff09\uff1a\u7b49\u5f85\u8986\u76d6 {wait_inc_orders} \u5355\u5bf9\u63d0\u524d {adv_inc_orders} \u5355\uff0c\u4e24\u8005\u5747\u4fdd\u7559 {wait_inc_ref}/131 \u539f\u627f\u8bfa\u3002\u51c6\u65f6\uff08{on_day}\uff09\uff1a\u4e24\u8005\u5747\u8986\u76d6 {wait_on_orders} \u5355\uff08{wait_on_ref}/131 \u539f\u627f\u8bfa\uff09\uff0c\u63d0\u524d\u4fdd\u7559 {adv_on_fefo}/126 \u5386\u53f2 FEFO \u5bf9 {wait_on_fefo}/126\u3002",
      dockIdScope: "\u72ec\u7acb\u56fa\u5b9a\u6a21\u62df\uff0c\u975e SCO \u5b9e\u65f6\u8fd0\u884c\uff0c\u5207\u52ff\u53d1\u8d27\u3002\u622a\u81f3 {closed_day} \u7684\u5df2\u9501\u5b9a\u884c\u4e0e 96 \u4e2a\u53d7\u4fdd\u62a4\u8ba2\u5355\u4fdd\u6301\u4e0d\u53d8\u3002\u4e24\u9879\u5047\u8bbe\uff1a{pqty} {psku}\uff08{pavail}\uff0c\u5230\u671f {pexp}\uff09\u4e0e {sqty} {ssku}\uff08{on_day}\uff0c\u5230\u671f {sexp}\uff09\u3002",
    },
  };
  for (const lang of Object.keys(COPY)) Object.assign(COPY[lang], DOCK_IDENTITY_COPY[lang]);

  const isHex64 = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

  function validateDockIdentity(data) {
    if (!exactKeys(data, ["cases", "format", "hypothesis", "packet_sha256", "physical_confirmation", "release_allowed", "simulation_only"])) return null;
    if (data.format !== "rushproof_dock_identity_v1" || data.simulation_only !== true
      || data.release_allowed !== false || data.physical_confirmation !== false || !isHex64(data.packet_sha256)) return null;
    const hyp = data.hypothesis;
    if (!exactKeys(hyp, ["arrivals", "cutoff", "expires_on", "policies", "quantity", "sku"])) return null;
    if (!isText(hyp.sku) || !isCount(hyp.quantity) || hyp.quantity < 1 || !isDay(hyp.expires_on) || !isDay(hyp.cutoff)) return null;
    if (!Array.isArray(hyp.arrivals) || hyp.arrivals.length !== 2 || !hyp.arrivals.every(isDay)) return null;
    if (!exactKeys(hyp.policies, ["20", "21"]) || !isText(hyp.policies["20"]) || !isText(hyp.policies["21"])) return null;
    if (!exactKeys(data.cases, DOCK_IDENTITY_CASES)) return null;
    for (const key of DOCK_IDENTITY_CASES) {
      const row = data.cases[key];
      if (!exactKeys(row, ["baskets", "changed_lot_orders", "closed_sha", "fefo_126", "new_plan", "orders",
        "previous_131_missing", "reference_131", "source_plan", "stock_sha"])) return null;
      if (![row.baskets, row.fefo_126, row.orders, row.reference_131].every(isCount)) return null;
      if (![row.changed_lot_orders, row.previous_131_missing].every(ids)) return null;
      if (row.reference_131 > row.orders || row.reference_131 + row.previous_131_missing.length !== 131) return null;
      if (![row.closed_sha, row.new_plan, row.source_plan, row.stock_sha].every(isHex64)) return null;
    }
    // The fixed comparison shares a total under delay, but not its original orders.
    const a = data.cases["advance|21|20|10|9"];
    const w = data.cases["wait|21|20|10|9"];
    if (a.orders !== w.orders || w.reference_131 !== 131 || !a.previous_131_missing.length) return null;
    for (const day of ["21|19", "20|20"]) {
      const advance = data.cases["advance|" + day + "|10|9"];
      const wait = data.cases["wait|" + day + "|10|9"];
      if (advance.reference_131 !== wait.reference_131 || advance.stock_sha !== wait.stock_sha) return null;
      if (day === "21|19" && advance.orders !== wait.orders) return null;
    }
    if (a.stock_sha !== w.stock_sha) return null;
    return data;
  }

  async function loadDockIdentity(fetcher = globalThis.fetch) {
    if (!globalThis.crypto?.subtle?.digest) return { error: "nocrypto" };
    let response;
    try {
      const signal = globalThis.AbortSignal?.timeout?.(8000);
      response = await fetcher(DOCK_IDENTITY_ENDPOINT, { signal, headers: { Accept: "application/json" }, cache: "no-store" });
    } catch {
      return { error: "unavailable" };
    }
    if (!response || !response.ok) return { error: "unavailable" };
    try {
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength > DOCK_IDENTITY_MAX_BYTES) return { error: "unverified" };
      if (await digest(bytes) !== DOCK_IDENTITY_SHA256) return { error: "unverified" };
      const data = validateDockIdentity(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
      return data ? { data } : { error: "unverified" };
    } catch {
      return { error: "unverified" };
    }
  }

  function renderDockIdentity(doc, extra, dockData, fetcher) {
    const section = extra.appendChild(el(doc, "details", "dock-identity"));
    section.id = "dock-identity";
    say(section.appendChild(el(doc, "summary")), "dockIdSummary");
    const status = section.appendChild(el(doc, "p", "arrival-example-status"));
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    const body = section.appendChild(el(doc, "div", "dock-identity-body"));

    let started = null;
    section.addEventListener("toggle", () => {
      if (!section.open || started) return;
      say(status, "loading");
      started = loadDockIdentity(fetcher).then((result) => {
        const idx = live.findIndex((entry) => entry.element === status);
        if (idx >= 0) live.splice(idx, 1);
        if (result.error) {
          say(status, result.error);
          return result;
        }
        status.textContent = "";
        const idData = result.data;
        const c = idData.cases;
        const advLate = c["advance|21|20|10|9"];
        const waitLate = c["wait|21|20|10|9"];
        const advInc = c["advance|20|20|10|9"];
        const waitInc = c["wait|20|20|10|9"];
        const advOn = c["advance|21|19|10|9"];
        const waitOn = c["wait|21|19|10|9"];
        const [onDay, lateDay] = idData.hypothesis.arrivals;
        const daysLeft = Math.round((new Date(idData.hypothesis.expires_on + "T00:00:00Z")
          - new Date(lateDay + "T00:00:00Z")) / 86400000);
        const missing = advLate.previous_131_missing.map((id) => id.slice(0, 8)).join(", ");

        say(body.appendChild(el(doc, "p", "arrival-example-advice")), "dockIdAdvice", {
          decision_day: { date: "2026-12-17" }, planned: waitOn.orders,
        });
        say(body.appendChild(el(doc, "p", "dock-identity-rule")), "dockIdRule", {
          late_day: { date: lateDay },
          days_left: daysLeft,
          wait_orders: waitLate.orders,
        });
        const contrast = body.appendChild(el(doc, "ul", "dock-identity-contrast"));
        say(contrast.appendChild(el(doc, "li", "dock-identity-wait")), "dockIdWait", {
          wait_ref: waitLate.reference_131,
          wait_baskets: waitLate.baskets,
        });
        say(contrast.appendChild(el(doc, "li", "dock-identity-advance")), "dockIdAdvance", {
          adv_ref: advLate.reference_131,
          adv_baskets: advLate.baskets,
          missing,
        });
        const moreDetails = body.appendChild(el(doc, "details", "dock-identity-more"));
        moreDetails.id = "dock-identity-more";
        say(moreDetails.appendChild(el(doc, "summary")), "dockIdMoreSummary");
        say(moreDetails.appendChild(el(doc, "p", "dock-identity-compare")), "dockIdCompare", {
          late_day: { date: lateDay },
          on_day: { date: onDay },
          wait_inc_orders: waitInc.orders,
          adv_inc_orders: advInc.orders,
          wait_inc_ref: waitInc.reference_131,
          wait_on_orders: waitOn.orders,
          wait_on_ref: waitOn.reference_131,
          adv_on_fefo: advOn.fefo_126,
          wait_on_fefo: waitOn.fefo_126,
        });
        say(moreDetails.appendChild(el(doc, "p", "arrival-example-caveat")), "dockIdScope", {
          closed_day: { date: new Date(Date.parse(idData.hypothesis.cutoff) - 86400000).toISOString().slice(0, 10) },
          pqty: dockData.primary.quantity,
          psku: dockData.primary.sku,
          pavail: { date: dockData.primary.available_on },
          pexp: { date: dockData.primary.expires_on },
          sqty: idData.hypothesis.quantity,
          ssku: idData.hypothesis.sku,
          on_day: { date: onDay },
          sexp: { date: idData.hypothesis.expires_on },
        });
        return result;
      });
    });
    return { section, status, body, ready: () => started };
  }

  const DOCK_PRINT_CLASS = "rp-dock-printing";
  const DOCK_PRINT_TIMEOUT_MS = 60000;
  let dockPrinting = false;

  function setPrintClass(body, on) {
    if (body.classList) {
      body.classList.toggle(DOCK_PRINT_CLASS, on);
      return;
    }
    const names = String(body.className || "").split(/\s+/).filter((name) => name && name !== DOCK_PRINT_CLASS);
    if (on) names.push(DOCK_PRINT_CLASS);
    body.className = names.join(" ");
  }

  /* One article, direct child of body, textContent only, values from the verified row, ISO dates.
     Each fact is its own sibling paragraph so the sheet reads at a glance. */
  function dockSheet(doc, d, row) {
    const sheet = el(doc, "article", "dock-print-sheet");
    sheet.id = "dock-print-sheet";
    sheet.setAttribute("lang", language());
    sheet.setAttribute("aria-hidden", "true");
    const add = (tag, className, key, values) => {
      sheet.appendChild(el(doc, tag, className)).textContent = format(key, values);
    };
    const gain = row.after < row.before;
    add("h1", "", "dockPrintTitle");
    add("p", "dock-print-notice", "dockPrintSeal");
    add("h2", "", "dockPrintDay", { sku: d.secondary.sku, day: row.day });
    add("p", "dock-print-result", gain ? "dockPrintGain" : "dockPrintTie",
      { orders: row.orders, original: d.original, before: row.before, after: row.after });
    add("p", "dock-print-recovered", row.kept.length ? "dockPrintRecovered" : "dockPrintRecoveredNone", { kept: row.kept.join(", ") });
    if (gain) add("p", "dock-print-swaps", "dockPrintSwaps", { changed: row.changed.join(", ") });
    add("p", "dock-print-review", row.late.length ? "dockPrintReview" : "dockPrintReviewNone", { late: row.late.join(", ") });
    add("p", "dock-print-next", gain ? "dockPrintNextGain" : "dockPrintNextTie");
    sheet.appendChild(el(doc, "footer", "dock-print-source")).textContent = format("dockPrintSource", { sha: DOCK_SHA256 })
      + " " + format("dockHypotheses", {
        pqty: d.primary.quantity, psku: d.primary.sku, pavail: d.primary.available_on, pexp: d.primary.expires_on,
        sqty: d.secondary.quantity, ssku: d.secondary.sku, sexp: d.secondary.expires_on, days: d.strict_days,
      });
    return sheet;
  }

  /* Native print of the sheet. A missing day is refused, never replaced by another day. State is removed on
     afterprint, on the end of print media (Safari may return from print() early), on any error, and after a
     timeout as a last resort. Nothing waits in a loop. notify(key) shows or clears a local message. */
  function printDock(doc, d, row, button, notify) {
    const body = doc && doc.body;
    const restoreFocus = doc?.activeElement === button;
    if (dockPrinting || !body) return;
    if (!row) {
      notify("dockPrintNoDay");
      return;
    }
    let sheet = null;
    let media = null;
    let timer = null;
    let sawPrint = false;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      dockPrinting = false;
      globalThis.removeEventListener?.("afterprint", finish);
      media?.removeEventListener?.("change", onMedia);
      if (timer !== null) globalThis.clearTimeout?.(timer);
      if (sheet && sheet.parentNode) sheet.parentNode.removeChild(sheet);
      setPrintClass(body, false);
      button.disabled = false;
      if (restoreFocus && doc.activeElement === body) button.focus?.({ preventScroll: true });
    };
    const onMedia = (event) => {
      if (event.matches) sawPrint = true;
      else if (sawPrint) finish();
    };
    dockPrinting = true;
    button.disabled = true;
    try {
      const stale = doc.getElementById?.("dock-print-sheet");
      if (stale && stale.parentNode) stale.parentNode.removeChild(stale);
      sheet = body.appendChild(dockSheet(doc, d, row));
      setPrintClass(body, true);
      globalThis.addEventListener?.("afterprint", finish);
      media = globalThis.matchMedia?.("print") || null;
      media?.addEventListener?.("change", onMedia);
      timer = globalThis.setTimeout?.(finish, DOCK_PRINT_TIMEOUT_MS) ?? null;
      globalThis.print();
      notify(null);
    } catch {
      finish();
      notify("dockPrintFailed");
    }
  }

  /* Fewer units than planned, or none: the conservative plan first, the action if the arrival fails, and the
     one-deferral alternative closed. Every number, ID and date comes from the verified document. */
  function renderPartial(doc, box, m, bytes) {
    const short = (id) => id.slice(0, 8);
    const { units, keep, defer, deferred_due: due } = m.partial;
    const section = box.appendChild(el(doc, "details", "arrival-partial"));
    say(section.appendChild(el(doc, "summary")), "partialSummary", { units, qty: m.qty });
    const body = section.appendChild(el(doc, "div", "arrival-partial-body"));
    say(body.appendChild(el(doc, "p")), "partialAnswer", {
      units, available: { date: m.available }, expiry: { date: m.expiry }, original: m.original, orders: keep.orders, added: keep.added.length,
    });
    say(body.appendChild(el(doc, "p")), "partialExposed", { count: keep.exposed.length });
    const list = body.appendChild(el(doc, "ul", "arrival-partial-ids"));
    for (const id of keep.exposed) {
      const item = list.appendChild(el(doc, "li"));
      item.textContent = short(id);
    }
    say(body.appendChild(el(doc, "p", "arrival-partial-action")), "partialMissing", {
      replay: keep.replay_without, frozen: keep.frozen_without, count: keep.exposed.length,
      frozen_original: keep.original_kept - keep.exposed.length,
    });
    const alt = body.appendChild(el(doc, "details", "arrival-defer"));
    // Keep the focused disclosure and its answer together above the bottom navigation.
    for (const details of [section, alt]) {
      details.addEventListener("toggle", () => {
        const trigger = details.querySelector("summary");
        if (!details.open || (doc.activeElement !== trigger && doc.activeElement !== doc.body)) return;
        const rect = trigger.getBoundingClientRect();
        const bar = doc.querySelector(".rp-tabbar")?.getBoundingClientRect();
        const limit = bar?.height ? bar.top : globalThis.innerHeight;
        if (rect.bottom <= 0 || rect.top >= limit || details.getBoundingClientRect().bottom <= limit) return;
        const header = doc.querySelector(".topbar")?.getBoundingClientRect().bottom || 0;
        const offset = rect.top - Math.max(header, 0) - 8;
        if (offset > 0) globalThis.scrollBy({ top: offset, behavior: "instant" });
      });
    }
    const order = short(defer.deferred[0]);
    say(alt.appendChild(el(doc, "summary")), "deferSummary");
    say(alt.appendChild(el(doc, "p")), "deferAnswer", { order, due: { date: due }, orders: defer.orders, kept: defer.original_kept, original: m.original });
    say(alt.appendChild(el(doc, "p")), "deferMissing", {
      kept: m.partial.replay_original.defer, replay: defer.replay_without, frozen: defer.frozen_without, count: defer.exposed.length,
      frozen_original: defer.original_kept - defer.exposed.length,
    });
    proof(doc, body, m, bytes);
    say(body.appendChild(el(doc, "p", "arrival-example-caveat")), "partialNote", { overdue: m.overdue });
  }

  /* Proof of the simulation: the exact bytes already checked against SHA256, offered from memory. No second
     request, no cache, nothing sent. Only reached after validation, and left out when the browser cannot build it. */
  function proof(doc, body, m, bytes) {
    if (!(bytes instanceof ArrayBuffer) || typeof globalThis.Blob !== "function"
      || typeof globalThis.URL?.createObjectURL !== "function") return;
    const href = globalThis.URL.createObjectURL(new globalThis.Blob([bytes.slice(0)], { type: "application/json" }));
    const row = body.appendChild(el(doc, "p", "arrival-example-proof"));
    const link = row.appendChild(el(doc, "a", "arrival-example-download"));
    link.setAttribute("href", href);
    link.setAttribute("download", PROOF_NAME);
    link.setAttribute("type", "application/json");
    link.setAttribute("aria-describedby", "arrival-example-proof-note");
    say(link, "proofLink", { units: m.partial.units, qty: m.qty });
    const note = body.appendChild(el(doc, "p", "arrival-example-caveat"));
    note.id = "arrival-example-proof-note";
    say(note, "proofNote");
  }

  function mount(doc = globalThis.document, fetcher) {
    const host = doc?.getElementById?.("arrival-example");
    const horizon = doc?.getElementById?.("receiving-horizon");
    if (!host || !horizon) return null;
    const details = el(doc, "details", "arrival-example");
    details.id = "arrival-choice";
    say(details.appendChild(el(doc, "summary")), "summary");
    const status = details.appendChild(el(doc, "p", "arrival-example-status"));
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    const content = details.appendChild(el(doc, "div", "arrival-example-body"));
    host.appendChild(details);

    const sync = () => { host.hidden = horizon.hidden; };
    sync();
    if (typeof globalThis.MutationObserver === "function") {
      new globalThis.MutationObserver(sync).observe(horizon, { attributes: true, attributeFilter: ["hidden"] });
    }

    let started = null;
    details.addEventListener("toggle", () => {
      if (!details.open) return;
      const scrollAtOpen = globalThis.scrollY;
      const reveal = () => {
        if (!details.open || host.hidden || globalThis.scrollY !== scrollAtOpen) return;
        const trigger = details.querySelector("summary");
        const rect = trigger.getBoundingClientRect();
        if (rect.top < 0 || rect.top >= globalThis.innerHeight) return;
        if (doc.activeElement !== trigger && doc.activeElement !== doc.body) return;
        if (content.getBoundingClientRect().bottom > globalThis.innerHeight - 76) {
          trigger.scrollIntoView({ block: "start", behavior: "instant" });
        }
      };
      if (started) {
        started.then(reveal);
        return;
      }
      say(status, "loading");
      started = load(fetcher).then((result) => {
        live.splice(live.findIndex((entry) => entry.element === status), 1);
        if (result.error) {
          say(status, result.error);
          reveal();
          return result;
        }
        status.textContent = "";
        render(doc, content, result.data, result.bytes, fetcher);
        reveal();
        return result;
      });
    });
    doc.addEventListener?.("holidayrush:languagechange", refresh);
    return { details, status, content, ready: () => started };
  }

  globalThis.ArrivalExample = {
    validate, model, load, mount, format, SHA256,
    validateDock, loadDock, DOCK_SHA256,
    validateDockIdentity, loadDockIdentity, DOCK_IDENTITY_SHA256,
  };
  if (globalThis.document) {
    if (globalThis.document.readyState === "loading") {
      globalThis.document.addEventListener("DOMContentLoaded", () => mount(), { once: true });
    } else {
      mount();
    }
  }
})();
