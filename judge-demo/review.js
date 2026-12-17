/* RushProof Read-Only Judge Demo controller (Neon, IS50).
 * Fetches relative ./case.json only (zero external URLs at runtime),
 * supports EN / PT-BR / ES / ZH-Hans with browser auto-detection,
 * switches between strict (>21d) and inclusive (>=21d) policies,
 * sorts exclusive promises by earliest ship-by date, and links active receipt download. */
(function () {
  "use strict";

  const COPY = Object.freeze({
    en: Object.freeze({
      docTitle: "RushProof — Read-Only SCO Policy Comparison",
      skipLink: "Skip to policy comparison",
      brandSub: "SCO Dispatch Triage · Read-only Judge Demo",
      langLabel: "Language",
      loadingTitle: "Loading verified SCO case…",
      expiryJump: "Compare possible expiry dates",
      pairedHeading: "Compare paired plan · {orders} orders",
      entryCompare: "Compare paired plan",
      savedOrders: "Compare plan · {count} promises left out",
      entryWait: "Checking paired plan…",
      entryUnavailable: "Comparison receipt unavailable.",
      entryFailed: "Paired plan unverified",
      downloadFailed: "Receipt download unavailable",
      pairedPreview: "+{orderDelta} orders by {end} vs FEFO, {weekPlan} vs {weekFefo} due by {week} · {unmet}\u00a0promises left out ({kept}/{fefo} kept) · +{basketDelta} physical baskets · {risk} fewer at-risk component units",
      scoreCaption: "Original RushProof plan vs FEFO",
      pairedCondition: "Simulation. Arrival unverified. Assumed expiry {expiry}.",
      pairedConditionLead: "SCO shows {shipment} as shipped. Check the lot expiry on arrival.",
      pairedOutcome: "{pairedOrders} orders ({pairedBaskets} physical baskets) vs {fefoOrders} ({fefoBaskets}) in FEFO. {kept}/{fefo} FEFO promises kept ({before} in the original plan). {risk} fewer at-risk component units due by 31 Jan.",
      pairedRestored: "{count} restored vs original plan",
      pairedReplaced: "{count} original plan orders replaced",
      pairedTarget: "The 22 Dec order stays covered. The {kept} orders kept include all {protected} protected in this simulation.",
      lotQuestion: "PART004 · Why a different lot on {ship}?",
      lotReason: "Paired plan before adjustments. Lot {lot} has {days} days left on {ship}. Strict requires more than {min} at shipment. Inclusive would allow {min} for this lot.",
      lotExample: "{ship} · {state} · {days} days left\nOrder {order} · {qty} units\nLot {lot} · Expires {expiry}",
      lotValid: "First lot",
      lotSwitch: "Other lot",
      replayOffline: "Shipment scenarios unavailable. You can still check the paired plan.",
      pairedDownload: "Download the paired-plan receipt (JSON)",
      pairedUnits: "{qty} units",
      pairedLanesSummary: "Compare with FEFO",
      pairedLanesHeading: "{common} orders in common",
      pairedLanesUnit: "orders",
      pairedLanesExit: "simulated exit, closed",
      pairedLanesOnlyFefo: "+{count} FEFO only",
      pairedLanesOnlyRp: "+{count} RushProof only",
      pairedLanesAria: "{name}: {common} common orders in {tens} blocks of 10 and {rem} in the last block, plus {extra} exclusive orders. Total {total} orders. Simulated exit closed.",
      pairedLanesNote: "Blocks of 10 plus {rem} in the last block. Exclusive: +{fefoOnly} FEFO, +{rpOnly} RushProof. Hypothetical expiry {expiry}. Inclusive ties at {incRp} orders.",
      pairedLanesNoteNoInc: "Blocks of 10 plus {rem} in the last block. Exclusive: +{fefoOnly} FEFO, +{rpOnly} RushProof. Hypothetical expiry {expiry}.",
      loadingDetail: "Reading the frozen snapshot comparison from case.json.",
      errorTitle: "Could not load case.json",
      errorDetail: "No figures were substituted. Confirm case.json is served beside this page and retry.",
      retryBtn: "Try again",
      simBadge: "Read-only simulation · Verified SCO snapshot",
      heroHeading: "Guided receipt comparison",
      simNotice: "Same SCO snapshot · {qty} {sku} units expected. Assumed expiry {expiry}.",
      tabStrict: "Strict (> {days} days)",
      policyLabel: "Shelf-life eligibility policy",
      tabStrictSub: "Published policy · rejects exactly {days} days left on promised ship date",
      tabInclusive: "Inclusive (≥ {days} days)",
      tabInclusiveSub: "Accepts exactly {days} days left on promised ship date",
      labelRushProof: "RushProof",
      labelRushProofStrict: "RushProof · original plan",
      labelFefo: "FEFO reference",
      labelRisk: "Units at risk",
      unitOrders: "complete orders",
      unitRisk: "vs FEFO",
      takeawayGain: "RushProof completes {rp} orders vs {fefo} with FEFO ({delta} units at risk) while keeping all {prot} orders from the initial plan covered.",
      takeawayTie: "Same order count ({rp} vs {fefo}, {delta} units at risk). RushProof alone covers {rpOnly} orders and FEFO alone covers {fefoOnly}. The {prot} protected orders stay covered.",
      takeawayOther: "RushProof: {rp} vs FEFO: {fefo} ({delta} units at risk) with {prot} orders from the initial plan still covered.",
      unitRiskStrict: "original plan vs FEFO",
      takeawayGainStrict: "Original plan: {rp} orders vs {fefo} with FEFO ({delta} units at risk), keeping all {prot} orders from the initial plan covered.",
      takeawayTieStrict: "Original plan: same order count ({rp} vs {fefo}, {delta} units at risk) still swaps {rpOnly} RushProof-only and {fefoOnly} FEFO-only promises, keeping {prot} orders from the initial plan covered.",
      takeawayOtherStrict: "Original plan: {rp} vs FEFO: {fefo} ({delta} units at risk) with {prot} orders from the initial plan still covered.",
      downloadStrict: "Download original strict-plan receipt (JSON)",
      downloadInclusive: "Download inclusive-plan receipt (JSON)",
      protectedNote: "{prot} orders from the initial plan stay covered · hold stays until physical receiving confirms lot and expiry.",
      originalHeading: "Original plan by ship date",
      promisesCompared: "FEFO promises left out: {original} here, {paired} in the paired plan.",
      promisesHeading: "Exclusive promises by earliest ship-by date",
      promisesSummary: "Sorted earliest ship-by first so you can inspect which customer promises change under {policy}.",
      inclusiveExclusivesNote: "Across the {count} exclusive orders on each side, RushProof covers {rp} physical baskets vs {fefo} in FEFO ({delta} baskets).",
      fefoOnlyHeading: "FEFO only ({count})",
      rpOnlyHeading: "RushProof only ({count})",
      earlierFefoNote: "Earliest exclusive promises: {count} FEFO-only order(s) ship earlier than the RushProof-only set.",
      emptyList: "No exclusive orders for this side.",
      detailsSummary: "Snapshot provenance & receipt verification",
      provJump: "Trace the numbers",
      provReadLabel: "SCO snapshot",
      provRead: "Open orders and stock lots were captured on {asOf}.",
      provCalcLabel: "RushProof and FEFO counts",
      provCalc: "Both plans count complete orders. The model holds the original lot assignments for {prot} orders.",
      provProjLabel: "Units at risk",
      provProj: "Estimated stock left in lots expiring by 31 Jan under each plan.",
      provHypoLabel: "Simulated receipt",
      provHypo: "The calculation assumes {qty} units with expiry on {exp}. Confirm the lot at receiving.",
      provNativeLabel: "Shipment recorded in SCO",
      provNative: "Shipment {ship}, {supplier}, purchase order {po}. Expected {eta}, {qty} units. Check shelf life at receiving.",
      provCase: "Case ID",
      provCommit: "Source commit",
      provSnapshot: "SCO snapshot SHA-256",
      provAsOf: "Snapshot date (as_of)",
      provReceipt: "Hypothetical receipt",
      provReceiptPaired: "Paired plan receipt",
      provReceiptOriginal: "Original strict plan receipt",
      provReceiptInclusive: "Inclusive plan receipt",
      provReceiptKept: "{kept}/{fefo} FEFO promises kept",
      provVerifyHint: "Compare the digest in the JSON with the rebuilt receipt.",
      verifyLink: "Check the paired receipt in this version’s guide",
      nativeProofLink: "Four saved SCO checks",
      nativeProofHeading: "What did SCO show?",
      nativeProofScope: "Saved SCO data. Check quantity and expiry on arrival.",
      scoShow: "Show 4 results",
      scoWait: "Checking file…",
      scoHide: "Hide results",
      scoChecked: "Stock Dec 11, 2026 · File checked · Saved Dec 16",
      scoError: "Cannot check file. Try again.",
      scoMismatch: "File or stock snapshot differs. Reload this version.",
      sco_supplier: "Suppliers",
      sco_supplier_result: "{on} of {all} deliveries on time",
      sco_supplier_why: "{rate} · All suppliers, by committed calendar day through Dec 11. Check late arrivals.",
      sco_lot: "PART004 · Stock Dec 11",
      sco_lot_result: "Dec 14 shipment · Switch lots",
      sco_lot_why: "Lot {first} has {days} days left on Dec 13, then {cutoff} on Dec 14. Strict needs over 21. Lot {next} has {left} days left on Dec 14.",
      sco_humidity: "Outdoor humidity",
      sco_humidity_result: "Nov 29 · Check indoors",
      sco_humidity_why: "KMDT · 07:56 to 08:56 UTC. Relative humidity ≥{pct}% for {minutes} minutes. Check the indoor sensor. Stock unchanged.",
      sco_dashboard: "IRIS BI",
      sco_dashboard_result: "{count} open weather alert",
      sco_dashboard_why: "The IRIS BI pivot, SQL and the SCO KPI agree on delivery timing.",
      nativeProofGuide: "Paired plan · 123/126 FEFO kept\nCheck in Docker",
      nativeRequire: "Use the source with scripts/verify_paired_units.py. Stop if it is missing. The v1.1.0 ZIP only runs the original plan.",
      nativeSteps: "Start RushProof with Docker from that folder. Once the Monday panel opens, save the Strict paired receipt beside compose.yaml. In that folder, run this in Terminal or Windows cmd.exe.",
      nativeResult: "Expect 123 orders in both plans, 8 added and 3 missed.",
      nativeProofInstall: "Original plan · 121/126 FEFO kept\nOne-click install · v1.1.0",
    }),
    "pt-BR": Object.freeze({
      docTitle: "RushProof — Comparação Somente Leitura de Políticas SCO",
      skipLink: "Ir para a comparação de políticas",
      brandSub: "Triagem de Expedição SCO · Demo Somente Leitura",
      langLabel: "Idioma",
      loadingTitle: "Carregando caso SCO verificado…",
      expiryJump: "Comparar validades possíveis",
      pairedHeading: "Comparar plano pareado · {orders} pedidos",
      entryCompare: "Comparar plano pareado",
      savedOrders: "Comparar plano · {count} promessas de fora",
      entryWait: "Conferindo o plano…",
      entryUnavailable: "Recibo da comparação indisponível.",
      entryFailed: "Plano sem verificação",
      downloadFailed: "Download do recibo indisponível",
      pairedPreview: "+{orderDelta} pedidos até {end} vs FEFO, {weekPlan} contra {weekFefo} com prazo até {week} · {unmet}\u00a0promessas de fora ({kept}/{fefo} mantidas) · +{basketDelta} cestas físicas · −{risk} unidades de componentes em risco",
      scoreCaption: "Plano RushProof original frente ao FEFO",
      pairedCondition: "Chegada a confirmar. Validade hipotética {expiry}.",
      pairedConditionLead: "SCO · Remessa {shipment} enviada. Confira a validade ao receber.",
      pairedOutcome: "{pairedOrders} pedidos ({pairedBaskets} cestas físicas) vs {fefoOrders} ({fefoBaskets}) no FEFO. {kept}/{fefo} promessas FEFO mantidas ({before} no plano original). {risk} unidades de componentes a menos em risco até 31/01.",
      pairedRestored: "{count} recuperados frente ao plano original",
      pairedReplaced: "{count} pedidos do plano original trocados",
      pairedTarget: "Mantém o pedido de 22/12. Os {kept} pedidos mantidos incluem os {protected} protegidos na simulação.",
      lotQuestion: "PART004 · Por que outro lote em {ship}?",
      lotReason: "Plano pareado antes dos ajustes. No envio de {ship} o lote {lot} teria {days} dias de validade. A regra estrita exige mais de {min} no envio. A inclusiva aceitaria {min} para esse lote.",
      lotExample: "{ship} · {state} · {days} dias no envio\nPedido {order} · {qty} unidades\nLote {lot} · Vence em {expiry}",
      lotValid: "Primeiro lote",
      lotSwitch: "Outro lote",
      replayOffline: "Cenários da remessa indisponíveis. Você ainda pode conferir o plano pareado.",
      pairedDownload: "Baixar o recibo do plano pareado (JSON)",
      pairedUnits: "{qty} un.",
      pairedLanesSummary: "Comparar com FEFO",
      pairedLanesHeading: "{common} pedidos em comum",
      pairedLanesUnit: "pedidos",
      pairedLanesExit: "saída simulada, fechada",
      pairedLanesOnlyFefo: "+{count} só FEFO",
      pairedLanesOnlyRp: "+{count} só RushProof",
      pairedLanesAria: "{name}: {common} pedidos em comum em {tens} blocos de 10 e {rem} no último bloco, mais {extra} pedidos exclusivos. Total {total} pedidos. Saída simulada fechada.",
      pairedLanesNote: "Blocos de 10 mais {rem} no último bloco. Exclusivos: +{fefoOnly} FEFO, +{rpOnly} RushProof. Validade hipotética {expiry}. Na inclusiva, empate em {incRp} pedidos.",
      pairedLanesNoteNoInc: "Blocos de 10 mais {rem} no último bloco. Exclusivos: +{fefoOnly} FEFO, +{rpOnly} RushProof. Validade hipotética {expiry}.",
      loadingDetail: "Lendo a comparação congelada em case.json.",
      errorTitle: "Não foi possível carregar case.json",
      errorDetail: "Nenhum número foi substituído. Verifique se case.json está disponível ao lado desta página e tente novamente.",
      retryBtn: "Tentar novamente",
      simBadge: "Simulação somente leitura · Snapshot SCO verificado",
      heroHeading: "Comparação do recebimento guiado",
      simNotice: "Mesma base SCO · {qty} unidades de {sku} previstas. Validade de {expiry} é hipótese.",
      tabStrict: "Estrita (> {days} dias)",
      policyLabel: "Regra de validade por lote",
      tabStrictSub: "Política publicada · rejeita exatamente {days} dias restantes na data prometida de envio",
      tabInclusive: "Inclusiva (≥ {days} dias)",
      tabInclusiveSub: "Aceita exatamente {days} dias restantes na data prometida de envio",
      labelRushProof: "RushProof",
      labelRushProofStrict: "RushProof · plano original",
      labelFefo: "Referência FEFO",
      labelRisk: "Unidades em risco",
      unitOrders: "pedidos completos",
      unitRisk: "vs FEFO",
      takeawayGain: "RushProof completa {rp} pedidos contra {fefo} do FEFO ({delta} unidades em risco), preservando os {prot} pedidos já cobertos pelo plano inicial.",
      takeawayTie: "Empate em número de pedidos ({rp} vs {fefo}, {delta} unidades em risco) ainda troca {rpOnly} promessas exclusivas do RushProof por {fefoOnly} do FEFO, mantendo os {prot} pedidos do plano inicial.",
      takeawayOther: "RushProof: {rp} vs FEFO: {fefo} ({delta} unidades em risco) com os {prot} pedidos do plano inicial preservados.",
      unitRiskStrict: "plano original vs FEFO",
      takeawayGainStrict: "Plano original: {rp} pedidos contra {fefo} do FEFO ({delta} unidades em risco), preservando os {prot} pedidos já cobertos pelo plano inicial.",
      takeawayTieStrict: "Plano original: empate em número de pedidos ({rp} vs {fefo}, {delta} unidades em risco) ainda troca {rpOnly} promessas exclusivas do RushProof por {fefoOnly} do FEFO, mantendo os {prot} pedidos do plano inicial.",
      takeawayOtherStrict: "Plano original: {rp} vs FEFO: {fefo} ({delta} unidades em risco) com os {prot} pedidos do plano inicial preservados.",
      downloadStrict: "Baixar recibo do plano estrito original (JSON)",
      downloadInclusive: "Baixar recibo do plano inclusivo (JSON)",
      protectedNote: "{prot} pedidos do plano inicial preservados · retenção mantida até o recebimento físico confirmar lote e validade.",
      originalHeading: "Plano original por data de envio",
      promisesCompared: "Promessas FEFO de fora: {original} aqui e {paired} no plano pareado.",
      promisesHeading: "Promessas exclusivas por data mais cedo",
      promisesSummary: "Ordenadas pela menor data de envio para mostrar quais promessas mudam na política {policy}.",
      inclusiveExclusivesNote: "Nos {count} pedidos exclusivos de cada lado, o RushProof soma {rp} cestas físicas contra {fefo} do FEFO ({delta} cestas).",
      fefoOnlyHeading: "Somente FEFO ({count})",
      rpOnlyHeading: "Somente RushProof ({count})",
      earlierFefoNote: "O FEFO cobre {count} pedidos com prazo anterior ao primeiro pedido exclusivo do RushProof.",
      emptyList: "Nenhum pedido exclusivo neste lado.",
      detailsSummary: "Proveniência do snapshot e verificação do recibo",
      provJump: "Ver origem dos números",
      provReadLabel: "Base de dados do SCO",
      provRead: "Os pedidos abertos e os lotes em estoque foram registrados em {asOf}.",
      provCalcLabel: "Contagens do RushProof e do FEFO",
      provCalc: "Os dois planos contam pedidos completos. O modelo mantém os lotes iniciais de {prot} pedidos.",
      provProjLabel: "Unidades em risco",
      provProj: "Estimativa do estoque que sobra em lotes com validade até 31/01 em cada plano.",
      provHypoLabel: "Recebimento simulado",
      provHypo: "O cálculo considera {qty} unidades com validade em {exp}. Confira o lote no recebimento.",
      provNativeLabel: "Remessa registrada no SCO",
      provNative: "Remessa {ship}, {supplier}, pedido de compra {po}. Previsão {eta}, {qty} unidades. Confira a validade no recebimento.",
      provCase: "ID do caso",
      provCommit: "Commit de origem",
      provSnapshot: "SHA-256 do snapshot SCO",
      provAsOf: "Data base (as_of)",
      provReceipt: "Remessa hipotética",
      provReceiptPaired: "Recibo do plano pareado",
      provReceiptOriginal: "Recibo do plano estrito original",
      provReceiptInclusive: "Recibo do plano inclusivo",
      provReceiptKept: "{kept}/{fefo} promessas FEFO mantidas",
      provVerifyHint: "Compare o hash no JSON com a do recibo reconstruído.",
      verifyLink: "Conferir o recibo pareado no guia desta versão",
      nativeProofLink: "Quatro consultas salvas do SCO",
      nativeProofHeading: "O que o SCO mostrou?",
      nativeProofScope: "Dados salvos do SCO. Confira quantidade e validade na chegada.",
      scoShow: "Ver 4 resultados",
      scoWait: "Conferindo arquivo…",
      scoHide: "Ocultar resultados",
      scoChecked: "Estoque de 11/12/2026 · Arquivo conferido · Salvo em 16/12",
      scoError: "Não foi possível conferir o arquivo. Tente de novo.",
      scoMismatch: "Arquivo ou estoque de outra versão. Recarregue a página.",
      sco_supplier: "Fornecedores",
      sco_supplier_result: "{on} de {all} entregas no prazo",
      sco_supplier_why: "{rate} · Todos os fornecedores, pelo dia prometido até 11/12. Confira os atrasos.",
      sco_lot: "PART004 · Saldo 11/12",
      sco_lot_result: "Envio 14/12 · Troque o lote",
      sco_lot_why: "Em 13/12 restam {days} dias no lote {first}. Em 14/12, só {cutoff}. A regra estrita exige mais de 21. No lote {next} restam {left} dias em 14/12.",
      sco_humidity: "Umidade externa",
      sco_humidity_result: "29/11 · Confira o interior",
      sco_humidity_why: "KMDT · 07:56 a 08:56 UTC. Umidade relativa ≥{pct}% por {minutes} minutos. Confira o sensor interno. Estoque inalterado.",
      sco_dashboard: "IRIS BI",
      sco_dashboard_result: "{count} alerta climático aberto",
      sco_dashboard_why: "A tabela do IRIS BI, o SQL e o indicador do SCO coincidem nos prazos de entrega.",
      nativeProofGuide: "Plano pareado · 123/126 FEFO mantidas\nConferir no Docker",
      nativeRequire: "Use a versão com scripts/verify_paired_units.py. Se faltar esse arquivo, pare. O ZIP v1.1.0 só roda o plano original.",
      nativeSteps: "Inicie o projeto com Docker nessa pasta. Quando o painel abrir, salve o recibo pareado da regra estrita ao lado de compose.yaml. Nessa pasta, execute no terminal ou no cmd.exe do Windows.",
      nativeResult: "Confira 123 pedidos em comum, 8 novos e 3 de fora.",
      nativeProofInstall: "Plano original · 121/126 FEFO mantidas\nInstalar em um clique · v1.1.0",
    }),
    es: Object.freeze({
      docTitle: "RushProof — Comparación de Políticas SCO (Solo Lectura)",
      skipLink: "Ir a la comparación de políticas",
      brandSub: "Triaje de Despacho SCO · Demo Solo Lectura",
      langLabel: "Idioma",
      loadingTitle: "Cargando caso SCO verificado…",
      expiryJump: "Comparar posibles vencimientos",
      pairedHeading: "Comparar plan pareado · {orders} pedidos",
      entryCompare: "Comparar plan pareado",
      savedOrders: "Comparar plan · {count} promesas excluidas",
      entryWait: "Comprobando el plan…",
      entryUnavailable: "Recibo de comparación no disponible.",
      entryFailed: "Plan sin verificar",
      downloadFailed: "Descarga del recibo no disponible",
      pairedPreview: "+{orderDelta} pedidos hasta el {end} vs FEFO, {weekPlan} contra {weekFefo} con plazo hasta el {week} · {unmet}\u00a0promesas fuera ({kept}/{fefo} cubiertas) · +{basketDelta} cestas físicas · −{risk} unidades de componentes en riesgo",
      scoreCaption: "Plan RushProof original frente a FEFO",
      pairedCondition: "Llegada por confirmar. Caducidad hipotética {expiry}.",
      pairedConditionLead: "SCO · Envío {shipment} despachado. Revise la caducidad al recibir.",
      pairedOutcome: "{pairedOrders} pedidos ({pairedBaskets} cestas físicas) vs {fefoOrders} ({fefoBaskets}) en FEFO. {kept}/{fefo} compromisos FEFO mantenidos ({before} en el plan original). {risk} unidades de componentes menos en riesgo hasta el 31/01.",
      pairedRestored: "{count} recuperados frente al plan original",
      pairedReplaced: "{count} pedidos del plan original sustituidos",
      pairedTarget: "Se mantiene el pedido del 22/12. Los {kept} pedidos que se mantienen incluyen los {protected} protegidos en la simulación.",
      lotQuestion: "PART004 · ¿Por qué otro lote el {ship}?",
      lotReason: "Plan pareado antes de los ajustes. Al enviar el {ship} al lote {lot} le quedarían {days} días. La regla estricta exige más de {min} al enviar. La inclusiva admitiría {min} para este lote.",
      lotExample: "{ship} · {state} · {days} días al enviar\nPedido {order} · {qty} unidades\nLote {lot} · Vence el {expiry}",
      lotValid: "Primer lote",
      lotSwitch: "Otro lote",
      replayOffline: "Escenarios del envío no disponibles. Aún puedes verificar el plan pareado.",
      pairedDownload: "Descargar el recibo del plan pareado (JSON)",
      pairedUnits: "{qty} uds.",
      pairedLanesSummary: "Comparar con FEFO",
      pairedLanesHeading: "{common} pedidos en común",
      pairedLanesUnit: "pedidos",
      pairedLanesExit: "salida simulada, cerrada",
      pairedLanesOnlyFefo: "+{count} solo FEFO",
      pairedLanesOnlyRp: "+{count} solo RushProof",
      pairedLanesAria: "{name}: {common} pedidos en común en {tens} bloques de 10 y {rem} en el último bloque, más {extra} pedidos exclusivos. Total {total} pedidos. Salida simulada cerrada.",
      pairedLanesNote: "Bloques de 10 más {rem} en el último bloque. Exclusivos: +{fefoOnly} FEFO, +{rpOnly} RushProof. Vencimiento hipotético {expiry}. En la inclusiva, empate en {incRp} pedidos.",
      pairedLanesNoteNoInc: "Bloques de 10 más {rem} en el último bloque. Exclusivos: +{fefoOnly} FEFO, +{rpOnly} RushProof. Vencimiento hipotético {expiry}.",
      loadingDetail: "Leyendo la comparación congelada desde case.json.",
      errorTitle: "No se pudo cargar case.json",
      errorDetail: "No se sustituyó ningún dato. Verifique que case.json esté servido junto a esta página e intente de nuevo.",
      retryBtn: "Intentar de nuevo",
      simBadge: "Simulación de solo lectura · Instantánea SCO verificada",
      heroHeading: "Comparación de recepción guiada",
      simNotice: "Misma base SCO · {qty} unidades de {sku} previstas. Caducidad del {expiry} como hipótesis.",
      tabStrict: "Estricta (> {days} días)",
      policyLabel: "Regla de caducidad por lote",
      tabStrictSub: "Política publicada · rechaza exactamente {days} días restantes en la fecha prometida de envío",
      tabInclusive: "Inclusiva (≥ {days} días)",
      tabInclusiveSub: "Acepta exactamente {days} días restantes en la fecha prometida de envío",
      labelRushProof: "RushProof",
      labelRushProofStrict: "RushProof · plan original",
      labelFefo: "Referencia FEFO",
      labelRisk: "Unidades en riesgo",
      unitOrders: "pedidos completos",
      unitRisk: "vs FEFO",
      takeawayGain: "RushProof completa {rp} pedidos frente a {fefo} con FEFO ({delta} unidades en riesgo), preservando los {prot} pedidos del plan inicial.",
      takeawayTie: "Un empate en número de pedidos ({rp} vs {fefo}, {delta} unidades en riesgo) sigue cambiando {rpOnly} promesas exclusivas de RushProof por {fefoOnly} de FEFO, conservando los {prot} pedidos del plan inicial.",
      takeawayOther: "RushProof: {rp} vs FEFO: {fefo} ({delta} unidades en riesgo) con los {prot} pedidos del plan inicial protegidos.",
      unitRiskStrict: "plan original vs FEFO",
      takeawayGainStrict: "Plan original: {rp} pedidos frente a {fefo} con FEFO ({delta} unidades en riesgo), preservando los {prot} pedidos del plan inicial.",
      takeawayTieStrict: "Plan original: empate en número de pedidos ({rp} vs {fefo}, {delta} unidades en riesgo) que sigue cambiando {rpOnly} promesas exclusivas de RushProof por {fefoOnly} de FEFO, conservando los {prot} pedidos del plan inicial.",
      takeawayOtherStrict: "Plan original: {rp} vs FEFO: {fefo} ({delta} unidades en riesgo) con los {prot} pedidos del plan inicial protegidos.",
      downloadStrict: "Descargar recibo del plan estricto original (JSON)",
      downloadInclusive: "Descargar recibo del plan inclusivo (JSON)",
      protectedNote: "{prot} pedidos del plan inicial protegidos · retención vigente hasta confirmar lote y caducidad en recepción.",
      originalHeading: "Plan original por fecha de envío",
      promisesCompared: "Promesas FEFO fuera del plan: {original} aquí y {paired} en el plan emparejado.",
      promisesHeading: "Promesas exclusivas por fecha más temprana",
      promisesSummary: "Ordenadas por fecha de envío más próxima para ver qué promesas cambian bajo {policy}.",
      inclusiveExclusivesNote: "En los {count} pedidos exclusivos de cada lado, RushProof suma {rp} cestas físicas frente a {fefo} de FEFO ({delta} cestas).",
      fefoOnlyHeading: "Solo FEFO ({count})",
      rpOnlyHeading: "Solo RushProof ({count})",
      earlierFefoNote: "Promesas más tempranas: {count} pedido(s) exclusivos de FEFO salen antes que el grupo exclusivo de RushProof.",
      emptyList: "Sin pedidos exclusivos en este lado.",
      detailsSummary: "Procedencia de la instantánea y verificación del recibo",
      provJump: "Ver origen de las cifras",
      provReadLabel: "Datos de SCO",
      provRead: "Los pedidos abiertos y los lotes en almacén se registraron el {asOf}.",
      provCalcLabel: "Recuentos de RushProof y FEFO",
      provCalc: "Ambos planes cuentan pedidos completos. El modelo mantiene los lotes iniciales de {prot} pedidos.",
      provProjLabel: "Unidades en riesgo",
      provProj: "Estimación del inventario restante en lotes que vencen hasta el 31/01 en cada plan.",
      provHypoLabel: "Recepción simulada",
      provHypo: "El cálculo supone {qty} unidades con caducidad el {exp}. Confirme el lote en recepción.",
      provNativeLabel: "Envío registrado en SCO",
      provNative: "Envío {ship}, {supplier}, orden de compra {po}. Llegada prevista {eta}, {qty} unidades. Compruebe la caducidad en recepción.",
      provCase: "ID del caso",
      provCommit: "Commit de origen",
      provSnapshot: "SHA-256 de instantánea SCO",
      provAsOf: "Fecha base (as_of)",
      provReceipt: "Recepción hipotética",
      provReceiptPaired: "Recibo del plan pareado",
      provReceiptOriginal: "Recibo del plan estricto original",
      provReceiptInclusive: "Recibo del plan inclusivo",
      provReceiptKept: "{kept}/{fefo} compromisos FEFO mantenidos",
      provVerifyHint: "Compare la huella del JSON con la del comprobante reconstruido.",
      verifyLink: "Verificar el recibo emparejado en la guía de esta versión",
      nativeProofLink: "Cuatro consultas guardadas de SCO",
      nativeProofHeading: "¿Qué mostró SCO?",
      nativeProofScope: "Datos guardados de SCO. Revise cantidad y caducidad al recibir.",
      scoShow: "Ver 4 resultados",
      scoWait: "Verificando archivo…",
      scoHide: "Ocultar resultados",
      scoChecked: "Inventario del 11/12/2026 · Archivo verificado · Guardado el 16/12",
      scoError: "No se pudo verificar el archivo. Inténtalo de nuevo.",
      scoMismatch: "El archivo o el inventario es de otra versión. Recarga la página.",
      sco_supplier: "Proveedores",
      sco_supplier_result: "{on} de {all} entregas a tiempo",
      sco_supplier_why: "{rate} · Todos los proveedores, según el día prometido hasta el 11/12. Revisa los retrasos.",
      sco_lot: "PART004 · Stock 11/12",
      sco_lot_result: "Envío 14/12 · Cambia de lote",
      sco_lot_why: "Al lote {first} le quedan {days} días el 13/12 y {cutoff} el 14/12. La regla estricta exige más de 21. Al lote {next} le quedan {left} días el 14/12.",
      sco_humidity: "Humedad exterior",
      sco_humidity_result: "29/11 · Revisa el interior",
      sco_humidity_why: "KMDT · 07:56 a 08:56 UTC. Humedad relativa ≥{pct}% durante {minutes} minutos. Revisa el sensor interior. Inventario sin cambios.",
      sco_dashboard: "IRIS BI",
      sco_dashboard_result: "{count} alerta meteorológica abierta",
      sco_dashboard_why: "La tabla de IRIS BI, SQL y el indicador de SCO coinciden en los plazos de entrega.",
      nativeProofGuide: "Plan emparejado · 123/126 FEFO mantenidas\nComprobar en Docker",
      nativeRequire: "Use la versión con scripts/verify_paired_units.py. Si falta ese archivo, deténgase. El ZIP v1.1.0 solo ejecuta el plan original.",
      nativeSteps: "Inicie el proyecto con Docker en esa carpeta. Cuando se abra el panel, guarde el comprobante emparejado de la regla estricta junto a compose.yaml. Ejecute esto en esa carpeta en la terminal o en cmd.exe de Windows.",
      nativeResult: "Compruebe 123 pedidos en común, 8 nuevos y 3 excluidos.",
      nativeProofInstall: "Plan original · 121/126 FEFO mantenidas\nInstalar en un clic · v1.1.0",
    }),
    "zh-Hans": Object.freeze({
      docTitle: "RushProof — SCO 策略只读对比演示",
      skipLink: "跳转到策略对比",
      brandSub: "SCO 发货分诊 · 评委只读演示",
      langLabel: "语言",
      loadingTitle: "正在加载已验证的 SCO 案例…",
      expiryJump: "比较有效期假设",
      pairedHeading: "比较配对方案 · {orders} 笔订单齐套",
      entryCompare: "比较配对方案",
      savedOrders: "比较方案 · 未保留 {count} 个承诺",
      entryWait: "正在核验配对方案…",
      entryUnavailable: "对比回执暂时不可用。",
      entryFailed: "配对方案未核验",
      downloadFailed: "回执无法下载",
      pairedPreview: "截至 {end} 较 FEFO +{orderDelta} 笔订单（截至 {week} 到期：{weekPlan} 对 {weekFefo}），{unmet} 项承诺未纳入（保留 {kept}/{fefo}）· +{basketDelta} 个实体礼篮 · 少 {risk} 件风险组件",
      scoreCaption: "RushProof 原方案与 FEFO 对比",
      pairedCondition: "模拟。到货待确认，假设有效期至 {expiry}。",
      pairedConditionLead: "SCO 显示运单 {shipment} 已发货。到货时请核对批次有效期。",
      pairedOutcome: "{pairedOrders} 笔订单（{pairedBaskets} 个实体礼篮）对比 FEFO {fefoOrders} 笔（{fefoBaskets} 个）。保留 {kept}/{fefo} 项 FEFO 承诺（原方案 {before} 项），截至 1 月 31 日少 {risk} 件风险组件。",
      pairedRestored: "较原方案恢复 {count} 单",
      pairedReplaced: "原方案中 {count} 单被替换",
      pairedTarget: "12 月 22 日的订单仍可齐套。保留的 {kept} 笔订单包含模拟中受保护的全部 {protected} 笔订单。",
      lotQuestion: "PART004 · {ship}为何更换批次？",
      lotReason: "调整前的配对方案。{ship}批次 {lot} 仅剩 {days} 天。严格规则要求发货时剩余超过 {min} 天，按含边界规则，该批次剩余 {min} 天也符合要求。",
      lotExample: "{ship} · {state} · 发货时剩 {days} 天\n订单 {order} · {qty} 件\n批次 {lot} · {expiry}到期",
      lotValid: "原批次",
      lotSwitch: "另一批次",
      replayOffline: "发货情景暂不可用。仍可核验配对方案。",
      pairedDownload: "下载配对方案回执（JSON）",
      pairedUnits: "{qty} 件",
      pairedLanesSummary: "与 FEFO 比较",
      pairedLanesHeading: "共有 {common} 笔订单",
      pairedLanesUnit: "笔订单",
      pairedLanesExit: "模拟出口，已关闭",
      pairedLanesOnlyFefo: "+{count} 仅 FEFO",
      pairedLanesOnlyRp: "+{count} 仅 RushProof",
      pairedLanesAria: "{name}：共有 {common} 笔订单（{tens} 组每组 10 笔，最后一组 {rem} 笔），另有 {extra} 笔独有订单，共 {total} 笔。模拟出口已关闭。",
      pairedLanesNote: "每组 10 笔，最后一组 {rem} 笔。独有订单：FEFO +{fefoOnly}，RushProof +{rpOnly}。假设效期 {expiry}。包容规则下订单数持平（{incRp} 笔）。",
      pairedLanesNoteNoInc: "每组 10 笔，最后一组 {rem} 笔。独有订单：FEFO +{fefoOnly}，RushProof +{rpOnly}。假设效期 {expiry}。",
      loadingDetail: "正在从 case.json 读取冻结快照对比数据。",
      errorTitle: "无法加载 case.json",
      errorDetail: "未以固定数字替代。请确认 case.json 与本页位于同一目录后重试。",
      retryBtn: "重试",
      simBadge: "只读模拟 · 已验证 SCO 快照",
      heroHeading: "引导收货方案对比",
      simNotice: "同一份 SCO 快照，预计到货 {qty} 件 {sku}。假设有效期至 {expiry}。",
      tabStrict: "严格（> {days} 天）",
      policyLabel: "批次效期判定规则",
      tabStrictSub: "已发布策略 · 在承诺发货日正好剩余 {days} 天时拒绝",
      tabInclusive: "包含（≥ {days} 天）",
      tabInclusiveSub: "在承诺发货日正好剩余 {days} 天时接受",
      labelRushProof: "RushProof",
      labelRushProofStrict: "RushProof · 原方案",
      labelFefo: "FEFO 基准",
      labelRisk: "风险件数",
      unitOrders: "完整订单",
      unitRisk: "较 FEFO",
      takeawayGain: "RushProof 完成 {rp} 笔订单，FEFO 完成 {fefo} 笔（风险件数 {delta}），同时保留初始方案覆盖的全部 {prot} 笔订单。",
      takeawayTie: "订单数相同（{rp} 对 {fefo}，风险件数 {delta}）仍会互换 {rpOnly} 笔 RushProof 独有承诺与 {fefoOnly} 笔 FEFO 独有承诺，同时保留初始方案覆盖的 {prot} 笔订单。",
      takeawayOther: "RushProof：{rp} 对 FEFO：{fefo}（风险件数 {delta}），保留初始方案覆盖的 {prot} 笔订单。",
      unitRiskStrict: "原方案较 FEFO",
      takeawayGainStrict: "原方案：完成 {rp} 笔订单，FEFO 完成 {fefo} 笔（风险件数 {delta}），同时保留初始方案覆盖的全部 {prot} 笔订单。",
      takeawayTieStrict: "原方案：订单数相同（{rp} 对 {fefo}，风险件数 {delta}）仍会互换 {rpOnly} 笔 RushProof 独有承诺与 {fefoOnly} 笔 FEFO 独有承诺，同时保留初始方案覆盖的 {prot} 笔订单。",
      takeawayOtherStrict: "原方案：{rp} 对 FEFO：{fefo}（风险件数 {delta}），保留初始方案覆盖的 {prot} 笔订单。",
      downloadStrict: "下载原严格规则方案回执（JSON）",
      downloadInclusive: "下载包含边界日方案回执（JSON）",
      protectedNote: "保留初始方案覆盖的 {prot} 笔订单 · 在收货处核实批次与效期前保持暂扣。",
      originalHeading: "原方案 · 按发货日期",
      promisesCompared: "未保留的 FEFO 承诺：原方案 {original} 项，配对方案 {paired} 项。",
      promisesHeading: "按最早发货日排序的独有承诺",
      promisesSummary: "按最早发货日升序排列，直观查看 {policy} 策略下哪些客户承诺发生变化。",
      inclusiveExclusivesNote: "各自独有的 {count} 笔订单中，RushProof 包含 {rp} 个实体礼篮，FEFO 包含 {fefo} 个（差值 {delta} 个礼篮）。",
      fefoOnlyHeading: "仅 FEFO 覆盖（{count}）",
      rpOnlyHeading: "仅 RushProof 覆盖（{count}）",
      earlierFefoNote: "更早承诺提示：有 {count} 笔仅 FEFO 覆盖的订单发货日早于 RushProof 独有集合。",
      emptyList: "该侧无独有订单。",
      detailsSummary: "快照溯源与回执核验",
      provJump: "追溯数据来源",
      provReadLabel: "SCO 数据快照",
      provRead: "未完成订单和库存批次记录于 {asOf}。",
      provCalcLabel: "RushProof 和 FEFO 的计数",
      provCalc: "两种方案均按完整订单计数。模型保留 {prot} 笔订单的原批次。",
      provProjLabel: "风险库存",
      provProj: "估算各方案在 1 月 31 日前到期的批次中剩余的库存。",
      provHypoLabel: "模拟收货",
      provHypo: "计算假定 {qty} 件货品于 {exp} 到期。请在收货时核实批次。",
      provNativeLabel: "SCO 中记录的来货",
      provNative: "来货 {ship}，供应商 {supplier}，采购订单 {po}。预计 {eta} 到达，{qty} 件。请在收货时核实有效期。",
      provCase: "案例 ID",
      provCommit: "源码提交 SHA",
      provSnapshot: "SCO 快照 SHA-256",
      provAsOf: "快照基准日 (as_of)",
      provReceipt: "假设来货",
      provReceiptPaired: "配对方案回执",
      provReceiptOriginal: "原严格规则方案回执",
      provReceiptInclusive: "包含边界日方案回执",
      provReceiptKept: "保留 {kept}/{fefo} 项 FEFO 承诺",
      provVerifyHint: "将 JSON 中的哈希与重新生成的凭证比对。",
      verifyLink: "在本版本指南中核对配对回执",
      nativeProofLink: "查看四项已保存的 SCO 核查结果",
      nativeProofHeading: "SCO 核查结果",
      nativeProofScope: "SCO 回放。收货时请核对数量和有效期。",
      scoShow: "查看四项结果",
      scoWait: "正在核对文件…",
      scoHide: "收起结果",
      scoChecked: "库存日期 2026 年 12 月 11 日 · 文件已核对 · 12 月 16 日保存",
      scoError: "无法核对文件，请重试。",
      scoMismatch: "文件或库存快照不匹配，请重新加载。",
      sco_supplier: "供应商",
      sco_supplier_result: "{all} 次送货中有 {on} 次准时",
      sco_supplier_why: "{rate} · 截至 12 月 11 日，按承诺的自然日统计。联系供应商前请查看延迟记录。",
      sco_lot: "PART004 · 12月11日库存",
      sco_lot_result: "12月14日换批发货",
      sco_lot_why: "{first} 在12月13日剩{days}天，14日剩{cutoff}天。严格要求超过21天。{next} 在12月14日剩{left}天。",
      sco_humidity: "室外湿度",
      sco_humidity_result: "11 月 29 日 · 检查室内湿度",
      sco_humidity_why: "KMDT 站 · 07:56 至 08:56 UTC，相对湿度连续 {minutes} 分钟≥{pct}%。请检查室内传感器。库存未变。",
      sco_dashboard: "IRIS BI",
      sco_dashboard_result: "{count} 条天气预警尚未关闭",
      sco_dashboard_why: "IRIS BI 透视表、SQL 和 SCO 指标的交付时效数据一致。",
      nativeProofGuide: "配对方案 · 保留 123/126 项 FEFO 承诺\n在 Docker 中核对",
      nativeRequire: "请使用包含 scripts/verify_paired_units.py 的版本。缺少该文件时请停止。v1.1.0 压缩包仅运行原方案。",
      nativeSteps: "在该目录中用 Docker 启动项目。周一面板打开后，将严格规则下的配对回执保存到 compose.yaml 所在目录。在该目录中使用终端或 Windows cmd.exe 运行以下命令。",
      nativeResult: "应有 123 个共同订单，新增 8 个，未覆盖 3 个。",
      nativeProofInstall: "原方案 · 保留 121/126 项 FEFO 承诺\n一键安装 · v1.1.0",
    }),
  });

  function detectLocale() {
    const langs = Array.isArray(navigator.languages) && navigator.languages.length
      ? navigator.languages
      : [navigator.language || "en"];
    for (const raw of langs) {
      const lower = String(raw || "").toLowerCase();
      if (lower.startsWith("pt")) return "pt-BR";
      if (lower.startsWith("es")) return "es";
      if (lower.startsWith("zh")) return "zh-Hans";
      if (lower.startsWith("en")) return "en";
    }
    return "en";
  }

  let locale = detectLocale();
  let languageChosen = false;
  let caseData = null;
  let activePolicyId = "strict";
  let pairedPlan = null;
  let pairedPending = true;
  let receiptReason = null;
  let pairedReceiptUrl = null;
  let pairedLanesActivation = null;
  let pairedMotionRuns = 0;
  let pairedMotionRaf = null;
  let pairedLanesBound = false;
  let stressCases = null;

  // SHA-256 of receipts/paired-promises.json, the digest listed for it in verify-manifest.json.
  // The paired plan, its replay and its provenance link appear only after this check passes.
  const PAIRED_RECEIPT_SHA256 = "36e5f21192a9b6f3f89777fba04232ea284f73bae25289e7537c8bfea3f04e18";
  // Physical basket totals verified exclusively for the strict paired receipt above
  // (scripts/verify_paired_units.py pin 1ea61ed1adbd11ae2da7622a52ffe7b1cf9819a5757de26a2caad6d0074f5f53;
  // never used for original or inclusive).
  const PAIRED_STRICT_BASKETS = Object.freeze({ paired: 261, fefo: 251, delta: 10 });
  // Frozen context.json fields cross-checked against the shipment, supplier and purchase line.
  // Both #provenance-list and #paired-condition require an exact match against these fields.
  const RECORDED_LEAD_PIN = Object.freeze({
    order_id: "50e1fd5c-cc22-4c90-be89-cb95d2ae6820",
    sku: "PART001",
    ship_by: "2026-12-22",
    expiry_cutoff_exclusive: "2027-01-12",
    as_of: "2026-12-11",
    snapshot_sha256: "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734",
    deficit_units: 1,
    shipment_id: "a91f55ee-528e-43a5-9dfc-97b445ea05e6",
    purchase_order_id: "9c2e279b-358d-4d10-88ce-0f309e8a6ee4",
    supplier_id: "SUP-0005",
    supplier_name: "Prairie Crunch Snacks",
    eta: "2026-12-11",
    quantity: 117,
    shelf_life_verified: false,
  });
  const sha256Hex = async (bytes) => Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (value) => value.toString(16).padStart(2, "0")
  ).join("");

  // This separate local replay is tied to the exact paired receipt, verified before
  // pairedPlan is set. It is deliberately outside the original six-file verification result.
  // Only the verified plan can opt into the shortcut without a scenario selector.
  // The shortcut opens the independent six-file check. It never confirms a shortage.
  function replayUnavailable(candidate, reason) {
    if (pairedPlan !== candidate) return;
    stressCases = null;
    const stress = $("shipment-stress");
    if (stress) {
      stress.hidden = true;
      stress.replaceChildren();
      delete stress.__stressShow;
    }
    console.warn("RushProof: shipment scenarios unavailable", reason);
    pairedPanel.setAttribute("data-replay", "unavailable:" + PAIRED_RECEIPT_SHA256);
    renderReplayNotice();
  }

  function renderReplayNotice() {
    const notice = $("shipment-notice");
    if (!notice) return;
    notice.hidden = !pairedPanel.getAttribute("data-replay");
    notice.textContent = notice.hidden ? "" : t("replayOffline");
  }

  async function loadStress(candidate) {
    if (pairedPlan !== candidate) return;
    if (typeof window.renderShipmentStress !== "function") return replayUnavailable(candidate, "renderer missing");
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller && setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch("./stress.json", {
        cache: "no-store", credentials: "omit", redirect: "error", signal: controller?.signal,
      });
      if (!response.ok) return replayUnavailable(candidate, "HTTP " + response.status);
      const bytes = await response.arrayBuffer();
      if (await sha256Hex(bytes) !== "ee30d0677c248261c81f21052f82ca7c196ee93a03f310ab98bb5566d1056b04") {
        return replayUnavailable(candidate, "digest mismatch");
      }
      if (pairedPlan !== candidate) return;
      stressCases = JSON.parse(new TextDecoder().decode(bytes));
      renderPairedPlan();
    } catch {
      replayUnavailable(candidate, controller?.signal.aborted ? "timeout" : "read error");
    } finally {
      if (controller) clearTimeout(timer);
    }
  }
  let recordedLead = null;
  let leadRequested = false;
  let caseRawBytes = null;
  let inclusiveExclusivesGen = 0;
  let inclusiveExclusivesVerified = null;
  let inclusiveExclusivesNoteEl = null;

  let inclusiveObserver = null;
  // Exclusive quantities from the pinned product/order CSVs, sorted by UUID.
  // Rebuild the exact signed-off bytes from the case instead of duplicating IDs.
  function inclusiveSupplement(view) {
    const quantities = (rows, units) => {
      const ids = rows.map(({ id }) => id).sort();
      if (ids.length !== units.length) throw new Error("coverage");
      return Object.fromEntries(ids.map((id, i) => [id, units[i]]));
    };
    return JSON.stringify({
      case_sha256: INCLUSIVE_PINS.case_sha256,
      csv_sha256: INCLUSIVE_PINS.csv_sha256,
      delta: -4,
      fefo_only: quantities(view.fefo_only, [2, 3, 3, 3, 3, 3, 3, 3]),
      products_sha256: INCLUSIVE_PINS.products_sha256,
      receipt_sha256: INCLUSIVE_PINS.receipt_sha256,
      rushproof_only: quantities(view.rushproof_only, [2, 3, 3, 1, 2, 2, 3, 3]),
    });
  }

  const INCLUSIVE_PINS = Object.freeze({
    case_sha256: "a205a2a3cec72ce0516b5877c6cb61a1948d5469a63eb9ee1f57e00b3150ce19",
    receipt_sha256: "7b7477b8af48d497bef8017a22274bc56e357d1ba631e8f0c149a2f54f9e35f1",
    csv_sha256: "3f3366b587f2eb19a53517fe208662f3e0b62023d812f618ec6ce438ece23496",
    products_sha256: "f94d761d56e7a3d0efee4edc5bdb36565413592c5e1f941d370077978b98de52",
    proof_sha256: "89be012e11b651be56027d38d79c348bda555a250b122c2cf73a73e670b62ea0",
  });

  // One choice for this document, including moves between sections. Save
  // on the active entry for Back and reload. A fresh link starts strict.
  // The verifier runs in a separate script. A new token is published only
  // after rendering the pinned case, even when browser history is unavailable.
  let activeCase = null;
  Object.defineProperty(globalThis, "RushProofActiveCase", { get: () => activeCase });

  function rememberView() {
    if (!caseData || !activeCase) return;
    try {
      const h = window.history;
      if (!h?.replaceState) return;
      const state = h.state;
      if (state !== null && Object.prototype.toString.call(state) !== "[object Object]") return;
      const rushProofView = { policy: activePolicyId, locale, version: INCLUSIVE_PINS.case_sha256 };
      const saved = state?.rushProofView;
      if (saved?.policy === activePolicyId && saved.locale === locale &&
          saved.version === rushProofView.version) return;
      h.replaceState({ ...state, rushProofView }, "");
    } catch {
      console.warn("RushProof could not save this view in browser history.");
    }
  }

  async function pinnedCase(bytes) {
    if (!bytes || !globalThis.crypto?.subtle) return null;
    try {
      const sha256 = await sha256Hex(bytes);
      return sha256 === INCLUSIVE_PINS.case_sha256 ? Object.freeze({ sha256 }) : null;
    } catch {
      console.warn("RushProof could not verify the displayed case.");
      return null;
    }
  }

  function previousView() {
    try {
      if (!window.history) return null;
      const view = window.history.state?.rushProofView;
      if (view?.version !== INCLUSIVE_PINS.case_sha256 ||
          typeof view.locale !== "string" ||
          !["strict", "inclusive"].includes(view.policy) ||
          !Object.prototype.hasOwnProperty.call(COPY, view.locale)) return null;
      return view;
    } catch {
      console.warn("RushProof could not restore this view. Using the original rule.");
      return null;
    }
  }

  // Following an in-page link creates a new entry without a state object.
  // popstate can precede hashchange and a fast reload can preempt the latter.
  window.addEventListener?.("popstate", rememberView);
  window.addEventListener?.("hashchange", rememberView);

  function utf8Bytes(text) {
    if (typeof TextEncoder === "function") return new TextEncoder().encode(text);
    return Uint8Array.from(text, (ch) => ch.charCodeAt(0));
  }

  function ensureInclusiveExclusivesNote() {
    if (inclusiveExclusivesNoteEl && inclusiveExclusivesNoteEl.parentNode) return inclusiveExclusivesNoteEl;
    const summary = $("promises-summary");
    const parent = summary && summary.parentNode ? summary.parentNode : null;
    if (!parent) return null;
    const note = document.createElement("p");
    note.id = "inclusive-exclusives-note";
    note.className = "section-sub";
    note.hidden = true;
    const idx = Array.prototype.indexOf.call(parent.children, summary);
    const nextEl = idx >= 0 ? parent.children[idx + 1] : null;
    if (nextEl && parent.insertBefore) parent.insertBefore(note, nextEl);
    else parent.appendChild(note);
    inclusiveExclusivesNoteEl = note;
    return note;
  }

  function clearInclusiveExclusivesNote() {
    if (!inclusiveExclusivesNoteEl) return;
    inclusiveExclusivesNoteEl.textContent = "";
    inclusiveExclusivesNoteEl.hidden = true;
  }

  function renderInclusiveExclusivesNote(verified) {
    const note = ensureInclusiveExclusivesNote();
    if (!note || !verified) return;
    note.textContent = t("inclusiveExclusivesNote", {
      count: verified.count,
      rp: verified.rp,
      fefo: verified.fefo,
      delta: formatSigned(verified.delta),
    });
    note.hidden = false;
  }

  function stopInclusiveObserver() {
    inclusiveObserver?.disconnect();
    inclusiveObserver = null;
  }

  function updateInclusiveExclusives(data, active) {
    stopInclusiveObserver();
    const run = ++inclusiveExclusivesGen;
    if (!data || !active || active.id !== "inclusive") {
      clearInclusiveExclusivesNote();
      return;
    }
    if (inclusiveExclusivesVerified && inclusiveExclusivesVerified.data === data) {
      renderInclusiveExclusivesNote(inclusiveExclusivesVerified);
      return;
    }
    clearInclusiveExclusivesNote();
    if (!caseRawBytes || typeof crypto === "undefined" || !crypto || !crypto.subtle || typeof crypto.subtle.digest !== "function") {
      return;
    }
    const anchor = $("promises-summary");
    if (!anchor?.parentNode) return;
    if (typeof IntersectionObserver !== "function") {
      void verifyInclusiveExclusives(data, active, run);
      return;
    }
    // Load only when this section comes into view. Tab navigation stays local.
    const observer = new IntersectionObserver((entries) => {
      if (observer !== inclusiveObserver || !entries.some((entry) => entry.isIntersecting)) return;
      stopInclusiveObserver();
      void verifyInclusiveExclusives(data, active, run);
    });
    inclusiveObserver = observer;
    observer.observe(anchor);
  }

  async function verifyInclusiveExclusives(data, view, run) {
    try {
      const response = await fetch("./receipts/inclusive.json", {
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
      });
      if (!response.ok || typeof response.arrayBuffer !== "function") return;
      const receiptBytes = await response.arrayBuffer();
      const supplement = inclusiveSupplement(view);
      const suppBytes = utf8Bytes(supplement);
      const [caseHash, receiptHash, suppHash] = await Promise.all([
        sha256Hex(caseRawBytes),
        sha256Hex(receiptBytes),
        sha256Hex(suppBytes),
      ]);
      if (run !== inclusiveExclusivesGen || caseData !== data || activePolicyId !== "inclusive") return;
      if (caseHash !== INCLUSIVE_PINS.case_sha256 ||
          receiptHash !== INCLUSIVE_PINS.receipt_sha256 ||
          suppHash !== INCLUSIVE_PINS.proof_sha256) return;
      const r = JSON.parse(new TextDecoder().decode(receiptBytes));
      const p = JSON.parse(supplement);
      if (p.case_sha256 !== INCLUSIVE_PINS.case_sha256 ||
          p.receipt_sha256 !== INCLUSIVE_PINS.receipt_sha256 ||
          p.csv_sha256 !== INCLUSIVE_PINS.csv_sha256 ||
          p.products_sha256 !== INCLUSIVE_PINS.products_sha256) return;
      if (view !== data.policies.find((a) => a.id === "inclusive") || view.receipt_sha256 !== r.receipt_sha256 ||
          r.policy?.id !== "inclusive" || r.policy.accept_day_21 !== true ||
          r.case_id !== data.case_id || view.rushproof !== view.fefo) return;
      const used = new Set();
      const sums = ["rushproof_only", "fefo_only"].map((k) => {
        if (!Array.isArray(view[k]) || !Array.isArray(r[k]) || !p[k] || typeof p[k] !== "object") {
          throw new Error("coverage");
        }
        if (view[k].length !== Object.keys(p[k]).length || view[k].length !== r[k].length) {
          throw new Error("coverage");
        }
        return view[k].reduce((sum, { id, ship_by }) => {
          if (!r[k].some((x) => x.id === id && x.ship_by === ship_by) ||
              used.has(id) || !Number.isSafeInteger(p[k][id]) || p[k][id] < 1) {
            throw new Error("membership");
          }
          used.add(id);
          return sum + p[k][id];
        }, 0);
      });
      if (sums[0] - sums[1] !== p.delta) return;
      if (run !== inclusiveExclusivesGen || caseData !== data || activePolicyId !== "inclusive") return;
      inclusiveExclusivesVerified = {
        data,
        count: view.rushproof_only.length,
        rp: sums[0],
        fefo: sums[1],
        delta: p.delta,
      };
      renderInclusiveExclusivesNote(inclusiveExclusivesVerified);
    } catch {
      if (run === inclusiveExclusivesGen) clearInclusiveExclusivesNote();
    }
  }

  const $ = (id) => document.getElementById(id);

  function t(key, vars) {
    const dict = COPY[locale] || COPY.en;
    const tpl = dict[key] || COPY.en[key] || key;
    return vars ? String(tpl).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : tpl;
  }

  // This saved query has its own digest, independent of the six plan files.
  const SCO_CHECKS_SHA = "f8e5dab96b392bec6a9a63c7d91f17c01dc1ec76a01cea487d34432fd358cbd3";
  let scoReading = null;
  let scoState = "idle";

  // The saved checks and the paired plan finish independently.
  function renderSavedOrders() {
    const link = $("saved-to-orders");
    if (!link) return;
    link.hidden = scoState !== "ready" || activePolicyId !== "strict" ||
      !pairedPlan || $("paired-plan").hidden;
    if (link.hidden) {
      link.removeAttribute("href");
      link.textContent = "";
      return;
    }
    link.textContent = t("savedOrders", {
      count: pairedPlan.fefo_orders - pairedPlan.alternative.kept_fefo,
    });
    link.setAttribute("href", "#paired-plan");
  }

  function renderSavedChecks() {
    renderSavedOrders();
    const button = $("sco-read");
    if (!button) return;
    const ready = scoState === "ready";
    button.hidden = !["error","mismatch"].includes(scoState);
    button.textContent = ({"pt-BR":"Conferir novamente",es:"Volver a comprobar","zh-Hans":"重新验证"})[locale] || "Check again";
    button.setAttribute("aria-expanded", String(ready));
    button.setAttribute("aria-disabled", String(scoState === "pending"));
    $("sco-message").textContent = scoState === "idle" ? "" :
      t(ready ? "scoChecked" : scoState === "pending" ? "scoWait" : scoState === "mismatch" ? "scoMismatch" : "scoError");
    $("sco-results").hidden = !ready;
    for (const key of ["supplier", "lot", "humidity", "dashboard"]) {
      $("native-proof-" + key).textContent = t("sco_" + key);
    }
    if (!ready) return;
    const { supplier, lot, weather, dashboard } = scoReading;
    const [first, next] = lot.switch;
    const fields = {
      on: supplier.on_time, all: supplier.delivered.toLocaleString(locale),
      rate: (supplier.on_time / supplier.delivered).toLocaleString(locale, {style: "percent", minimumFractionDigits: 1}),
      cutoff: scoReading.excluded_at_switch.days_left,
      first: first.id, days: first.days_left, next: next.id, left: next.days_left,
      pct: weather.threshold_pct, minutes: weather.window_minutes, count: dashboard.open_advisories,
    };
    for (const key of ["supplier", "lot", "humidity", "dashboard"]) {
      $("sco-" + key + "-result").textContent = t("sco_" + key + "_result", fields);
      $("sco-" + key + "-why").textContent = t("sco_" + key + "_why", fields);
    }
  }

  async function toggleSavedChecks() {
    if (scoState === "pending") return;
    if (scoState === "ready") {
      scoState = "idle";
      scoReading = null;
      for (const item of $("sco-results").querySelectorAll("details")) item.open = false;
      renderSavedChecks();
      return;
    }
    scoState = "pending";
    renderSavedChecks();
    if (typeof AbortController !== "function") {
      scoReading = null;
      scoState = "error";
      renderSavedChecks();
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch("./receipts/sco-tasks-snapshot.json", {
        cache: "no-store", credentials: "omit", redirect: "error", signal: controller.signal,
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const bytes = await response.arrayBuffer();
      if (await sha256Hex(bytes) !== SCO_CHECKS_SHA) throw new Error("SCO file mismatch");
      const data = JSON.parse(new TextDecoder().decode(bytes));
      if (!caseData || data.live !== false || data.as_of !== caseData.as_of ||
          data.snapshot_sha256 !== caseData.snapshot_sha256) throw new Error("Different snapshot");
      scoReading = data;
      scoState = "ready";
    } catch (error) {
      scoReading = null;
      scoState = ["SCO file mismatch", "Different snapshot"].includes(error.message) ? "mismatch" : "error";
      console.warn("RushProof: saved SCO checks unavailable", error);
    } finally {
      clearTimeout(timer);
      renderSavedChecks();
    }
  }

  function formatSigned(n) {
    if (typeof n !== "number" || !Number.isFinite(n)) return "—";
    if (n > 0) return "+" + n;
    return String(n);
  }

  function sortPromises(list) {
    return [...(Array.isArray(list) ? list : [])].sort((a, b) => {
      const da = String(a?.ship_by || "");
      const db = String(b?.ship_by || "");
      if (da !== db) return da.localeCompare(db);
      return String(a?.id || "").localeCompare(String(b?.id || ""));
    });
  }

  function validateCasePayload(data) {
    if (!data || typeof data !== "object") throw new Error("Invalid case payload");
    if (!data.case_id || !data.receipt || !Array.isArray(data.policies) || data.policies.length === 0) {
      throw new Error("Missing required case.json fields");
    }
    // A mislabeled tab would attach the wrong day-21 rule to a valid receipt.
    const expected = [
      { id: "strict", minimum_days: 21, accept_day_21: false },
      { id: "inclusive", minimum_days: 21, accept_day_21: true },
    ];
    if (data.policies.length !== expected.length) {
      throw new Error("Expected strict and inclusive policies");
    }
    for (const [i, p] of data.policies.entries()) {
      const want = expected[i];
      for (const key of Object.keys(want)) {
        if (p?.[key] !== want[key]) {
          throw new Error(`Invalid ${want.id} policy field in case.json: ${key}`);
        }
      }
      if (!Number.isInteger(p.rushproof) || !Number.isInteger(p.fefo)
          || p.receipt_url !== `receipts/${p.id}.json`) {
        throw new Error("Invalid policy entry in case.json");
      }
    }
    return data;
  }

  function policyShortName(p) {
    return p.accept_day_21
      ? t("tabInclusive", { days: p.minimum_days })
      : t("tabStrict", { days: p.minimum_days });
  }

  function renderStaticChrome() {
    document.documentElement.lang = locale;
    document.title = t("docTitle");
    $("skip-link").textContent = t("skipLink");
    $("brand-sub").textContent = t("brandSub");
    $("expiry-jump").textContent = t("expiryJump");
    $("lang-label").textContent = t("langLabel");
    $("lang-select").setAttribute("aria-label", t("langLabel"));
    $("policy-tablist").setAttribute("aria-label", t("policyLabel"));
    $("lang-select").value = locale;
    $("retry-btn").textContent = t("retryBtn");
  }

  function showState(kind, detailText) {
    const card = $("status-card");
    card.hidden = false;
    card.setAttribute("data-state", kind);
    card.setAttribute("role", kind === "error" ? "alert" : "status");
    $("demo-app").hidden = true;
    if (kind === "loading") {
      $("status-title").textContent = t("loadingTitle");
      $("status-detail").textContent = t("loadingDetail");
      $("status-actions").hidden = true;
    } else {
      $("status-title").textContent = t("errorTitle");
      $("status-detail").textContent = detailText ? `${t("errorDetail")} (${detailText})` : t("errorDetail");
      $("status-actions").hidden = false;
    }
  }

  function renderPromiseList(container, items) {
    container.replaceChildren();
    if (!items.length) {
      const li = document.createElement("li");
      li.className = "promise-item";
      li.textContent = t("emptyList");
      container.append(li);
      return;
    }
    for (const item of items) {
      const li = document.createElement("li");
      li.className = "promise-item";
      const d = document.createElement("span");
      d.className = "promise-date";
      d.textContent = String(item.ship_by || "—");
      const id = document.createElement("span");
      id.className = "promise-id";
      id.textContent = String(item.id || "").slice(0, 8);
      id.title = String(item.id || "");
      li.append(d, id);
      container.append(li);
    }
  }

  function renderProvenance(data, policy) {
    const dl = $("provenance-list");
    const focused = dl.contains(document.activeElement) ? document.activeElement.closest(".prov-receipt") : null;
    const focusedPlan = focused ? focused.dataset.plan : null;
    dl.replaceChildren();
    const r = data.receipt;
    const sources = [
      [t("provReadLabel"), t("provRead", { asOf: data.as_of })],
      [t("provCalcLabel"), t("provCalc", { prot: data.protected_count })],
      [t("provProjLabel"), t("provProj")],
      [t("provHypoLabel"), t("provHypo", { qty: r.quantity, exp: r.expires_on })],
    ];
    if (recordedLead) {
      sources.push([t("provNativeLabel"), t("provNative", {
        ship: recordedLead.shipment_id.slice(0, 8), supplier: recordedLead.supplier_name,
        po: recordedLead.purchase_order_id.slice(0, 8), eta: recordedLead.eta, qty: recordedLead.quantity,
      })]);
    }
    const rows = [
      ...sources,
      [t("provCase"), String(data.case_id)],
      [t("provCommit"), String(data.source_commit || "—")],
      [t("provSnapshot"), String(data.snapshot_sha256 || "—")],
      [t("provAsOf"), String(data.as_of || "—")],
      [t("provReceipt"), `${r.sku} · ${r.quantity} · ${r.available_on} → ${r.expires_on}`],
    ];
    for (const [index, [label, value]] of rows.entries()) {
      const wrap = document.createElement("div");
      wrap.className = index < sources.length ? "prov-row prov-method" : "prov-row";
      const dt = document.createElement("dt");
      dt.textContent = label;
      const dd = document.createElement("dd");
      dd.textContent = value;
      wrap.append(dt, dd);
      dl.append(wrap);
    }
    // Receipt rows: the verified paired receipt first (strict only), then the policy's own receipt.
    const receipts = [];
    if (policy.id === "strict" && pairedPlan) {
      const paired = $("paired-download");
      receipts.push({
        plan: "paired", name: t("provReceiptPaired"),
        kept: pairedPlan.alternative.kept_fefo, fefo: pairedPlan.fefo_orders,
        href: paired.getAttribute("href"), download: paired.getAttribute("download"), label: pairedDownloadLabel(),
      });
    }
    const own = receiptLink(policy);
    receipts.push({
      plan: policy.id === "strict" ? "original" : "inclusive",
      name: t(policy.id === "strict" ? "provReceiptOriginal" : "provReceiptInclusive"),
      kept: Array.isArray(policy.fefo_only) ? policy.fefo - policy.fefo_only.length : null, fefo: policy.fefo,
      ...own,
    });
    receipts.forEach((receipt, index) => {
      const wrap = document.createElement("div");
      wrap.className = "prov-row prov-receipt";
      wrap.dataset.plan = receipt.plan;
      const dt = document.createElement("dt");
      dt.textContent = Number.isInteger(receipt.kept) && receipt.kept >= 0 && receipt.kept <= receipt.fefo
        ? `${receipt.name} · ${t("provReceiptKept", { kept: receipt.kept, fefo: receipt.fefo })}`
        : receipt.name;
      const dd = document.createElement("dd");
      const link = document.createElement("a");
      link.href = receipt.href;
      link.download = receipt.download;
      link.textContent = receipt.label;
      dd.append(link);
      if (index === receipts.length - 1) {
        const hint = document.createElement("span");
        hint.className = "prov-hint";
        hint.textContent = t("provVerifyHint");
        dd.append(" ", hint);
      }
      wrap.append(dt, dd);
      dl.append(wrap);
    });
    if (focusedPlan) {
      const target = dl.querySelector(`.prov-receipt[data-plan="${focusedPlan}"] a`) || $("details-summary");
      target.focus({ preventScroll: true });
    }
  }

  function receiptLink(policy) {
    return {
      href: `./${policy.receipt_url.replace(/^\.\//, "")}`,
      download: `rushproof-${policy.id}-receipt.json`,
      label: t(policy.id === "strict" ? "downloadStrict" : "downloadInclusive"),
    };
  }

  function renderTabs(policies) {
    const bar = $("policy-tablist");
    const existing = Array.from(bar.children || []);
    const reuse = existing.length === policies.length &&
      policies.every((p, idx) => existing[idx]?.id === `tab-${p.id}` && existing[idx]?.children?.length >= 2);
    if (!reuse) bar.replaceChildren();
    policies.forEach((p, idx) => {
      let btn = reuse ? existing[idx] : null;
      let title;
      let sub;
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "policy-tab";
        btn.id = `tab-${p.id}`;
        btn.setAttribute("role", "tab");
        btn.setAttribute("aria-controls", "policy-panel");
        title = document.createElement("span");
        sub = document.createElement("span");
        sub.className = "policy-tab-sub";
        btn.append(title, sub);
        btn.addEventListener("click", () => {
          if (activePolicyId === p.id) return;
          activePolicyId = p.id;
          rememberView();
          renderCase();
        });
        btn.addEventListener("keydown", (ev) => {
          let nextIdx = null;
          if (ev.key === "ArrowRight") nextIdx = (idx + 1) % policies.length;
          else if (ev.key === "ArrowLeft") nextIdx = (idx - 1 + policies.length) % policies.length;
          else if (ev.key === "Home") nextIdx = 0;
          else if (ev.key === "End") nextIdx = policies.length - 1;
          if (nextIdx !== null) {
            ev.preventDefault();
            const nextId = policies[nextIdx].id;
            if (activePolicyId !== nextId) {
              activePolicyId = nextId;
              rememberView();
              renderCase();
            }
            const target = $(`tab-${activePolicyId}`);
            if (target) target.focus({ preventScroll: true });
          }
        });
        bar.append(btn);
      } else {
        title = btn.children[0];
        sub = btn.children[1];
      }

      const selected = p.id === activePolicyId;
      btn.setAttribute("aria-selected", selected ? "true" : "false");
      btn.tabIndex = selected ? 0 : -1;
      title.textContent = policyShortName(p);
      sub.textContent = `RushProof ${p.rushproof} · FEFO ${p.fefo}`;
      const boundary = t(p.accept_day_21 ? "tabInclusiveSub" : "tabStrictSub", { days: p.minimum_days });
      btn.setAttribute("aria-label", `${title.textContent} ${sub.textContent}. ${t("unitOrders")}. ${boundary}.`);
    });
  }

  const PAIRED_PERIODS = Object.freeze({ end: "2027-01-25", weekEnd: "2026-12-20", weekPlan: 71, weekFefo: 72 });
  function formatPairedDate(iso, withYear = false) {
    return new Intl.DateTimeFormat(locale, {
      day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC",
    }).format(new Date(iso));
  }

  function pairedDownloadLabel() {
    // Changing the shipment scenario never changes the verified file.
    const { quantity, expires_on } = pairedPlan.receipt;
    const units = t("pairedUnits", { qty: quantity });
    return [t("pairedDownload"), units, formatPairedDate(expires_on)].join(" · ");
  }

  function renderPairedCondition() {
    if (activePolicyId !== "strict" || !pairedPlan) return;
    const base = t("pairedCondition", { expiry: formatPairedDate(pairedPlan.receipt.expires_on, true) });
    if (!recordedLead) {
      $("paired-condition").textContent = base;
      return;
    }
    const leadSentence = t("pairedConditionLead", { shipment: recordedLead.shipment_id.slice(0, 8) });
    const sep = locale === "zh-Hans" ? "" : " ";
    $("paired-condition").textContent = `${base}${sep}${leadSentence}`;
  }

  function svgEl(tag, attrs = {}) {
    const el = typeof document.createElementNS === "function"
      ? document.createElementNS("http://www.w3.org/2000/svg", tag)
      : document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  }

  function setCssVar(el, name, val) {
    if (el && el.style && typeof el.style.setProperty === "function") {
      el.style.setProperty(name, String(val));
    }
  }

  function prefersReducedMotion() {
    try {
      return typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches === true;
    } catch {
      return false;
    }
  }

  function stopPairedMotion() {
    if (pairedMotionRaf !== null && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(pairedMotionRaf);
    }
    pairedMotionRaf = null;
    const lanes = $("paired-lanes");
    if (lanes) lanes.setAttribute("data-motion", "static");
  }

  function playPairedMotion() {
    stopPairedMotion();
    const disc = $("paired-lanes-disclosure");
    const lanes = $("paired-lanes");
    if (!disc || !disc.open || !lanes || activePolicyId !== "strict" || !pairedPlan) return;
    if (prefersReducedMotion()) {
      lanes.setAttribute("data-motion", "static");
      return;
    }
    const trigger = () => {
      pairedMotionRaf = null;
      if (!disc.open || activePolicyId !== "strict" || !pairedPlan) return;
      pairedMotionRuns += 1;
      lanes.setAttribute("data-motion-runs", String(pairedMotionRuns));
      lanes.setAttribute("data-motion", "playing");
    };
    if (typeof window.requestAnimationFrame === "function") {
      pairedMotionRaf = window.requestAnimationFrame(trigger);
    } else {
      trigger();
    }
  }

  function buildSummaryIcon() {
    const icon = svgEl("svg", {
      viewBox: "0 0 24 24",
      width: "16",
      height: "16",
      class: "paired-summary-icon",
      "aria-hidden": "true",
      focusable: "false",
    });
    icon.appendChild(svgEl("path", { d: "M12 3L2 8l10 5 10-5-10-5z", fill: "none", stroke: "currentColor", "stroke-width": "1.8" }));
    icon.appendChild(svgEl("path", { d: "M2 13l10 5 10-5", fill: "none", stroke: "currentColor", "stroke-width": "1.8" }));
    icon.appendChild(svgEl("path", { d: "M2 17.5l10 5 10-5", fill: "none", stroke: "currentColor", "stroke-width": "1.8" }));
    return icon;
  }

  function ensurePairedLanesDisclosure() {
    const existing = $("paired-lanes-disclosure");
    const outcome = $("paired-outcome");
    const parent = outcome && outcome.parentNode ? outcome.parentNode : null;
    if (existing && existing.parentNode) return existing;
    if (!parent) return null;

    const disc = document.createElement("details");
    disc.id = "paired-lanes-disclosure";
    disc.className = "paired-lanes-disclosure";
    disc.open = false;

    const summary = document.createElement("summary");
    summary.id = "paired-lanes-summary";
    summary.className = "paired-lanes-summary";
    const summaryText = document.createElement("span");
    summaryText.id = "paired-lanes-summary-text";
    summary.append(buildSummaryIcon(), summaryText);

    const container = document.createElement("div");
    container.id = "paired-lanes";
    container.className = "paired-lanes";
    container.setAttribute("role", "region");
    container.setAttribute("aria-labelledby", "paired-lanes-heading");
    container.setAttribute("aria-describedby", "paired-lanes-note");
    container.setAttribute("data-motion", "static");
    container.setAttribute("data-motion-runs", String(pairedMotionRuns));

    disc.append(summary, container);

    const stress = $("shipment-stress");
    const checkBtn = $("paired-check-exceptions");
    if (stress && stress.parentNode === parent && parent.insertBefore) {
      parent.insertBefore(disc, stress);
    } else if (checkBtn && checkBtn.parentNode === parent) {
      const idx = Array.prototype.indexOf.call(parent.children, checkBtn);
      const nextEl = idx >= 0 ? parent.children[idx + 1] : null;
      if (nextEl && parent.insertBefore) parent.insertBefore(disc, nextEl);
      else parent.appendChild(disc);
    } else {
      parent.appendChild(disc);
    }

    if (!pairedLanesBound) {
      pairedLanesBound = true;
      // Native Enter and Space also dispatch click. Check cancellation after propagation.
      summary.addEventListener("click", (event) => {
        pairedLanesActivation = event.isTrusted && !disc.open ? event : null;
      });
      disc.addEventListener("toggle", () => {
        if (!disc.open) {
          pairedLanesActivation = null;
          stopPairedMotion();
          return;
        }
        const explicit = pairedLanesActivation && !pairedLanesActivation.defaultPrevented;
        pairedLanesActivation = null;
        if (explicit && activePolicyId === "strict" && pairedPlan && pairedPanel.open) {
          // Keep both conveyors in view before starting, without moving keyboard focus.
          const bounds = disc.getBoundingClientRect?.();
          if (bounds && (bounds.bottom > window.innerHeight || bounds.top < 0)) {
            disc.scrollIntoView({ block: "start", behavior: "instant" });
          }
          playPairedMotion();
        } else stopPairedMotion();
      });
    }
    return disc;
  }

  function buildCrateGroup(w, h, d, remValue) {
    const partial = remValue > 0;
    const g = svgEl("g");
    g.appendChild(svgEl("ellipse", { cx: w / 2, cy: h + 1, rx: w / 2 + 1, ry: 1.8, class: "p6-sh" }));
    g.appendChild(svgEl("path", { d: `M0 0 l${d} ${-d} h${w} l${-d} ${d}z`, class: "p6-f-s3" }));
    g.appendChild(svgEl("path", { d: `M${w} 0 l${d} ${-d} v${h} l${-d} ${d}z`, class: "p6-f-s2" }));
    g.appendChild(svgEl("rect", { x: 0, y: 0, width: w, height: h, rx: 2.5, class: "p6-f-s" }));
    if (partial) {
      g.appendChild(svgEl("rect", { x: 1.4, y: (h * 0.4).toFixed(1), width: w - 2.8, height: (h * 0.6 - 1.4).toFixed(1), rx: 1.5, class: "p6-f-s3" }));
    } else {
      g.appendChild(svgEl("path", { d: `M2.5 ${h / 2} H${w - 2.5}`, class: "p6-st p6-s-line", "stroke-width": 1.2 }));
    }
    const outlineAttrs = { x: 0.75, y: 0.75, width: w - 1.5, height: h - 1.5, rx: 2, class: "p6-st p6-s-ink", "stroke-width": 1.3 };
    if (partial) outlineAttrs["stroke-dasharray"] = "2.5 2";
    g.appendChild(svgEl("rect", outlineAttrs));
    if (partial) {
      const txt = svgEl("text", { x: w / 2, y: h - 3, "text-anchor": "middle", class: "p6-crate-rem" });
      txt.textContent = String(remValue);
      g.appendChild(txt);
    }
    return g;
  }

  function buildMiniBasketGroup(isRp) {
    const g = svgEl("g");
    const strokeCls = isRp ? "p6-s-b" : "p6-s-ink";
    const fillCls = isRp ? "p6-f-b" : "p6-f-bm";
    g.appendChild(svgEl("path", { d: "M-6 -11 a6 6 0 0 1 12 0", class: `p6-st ${strokeCls}`, "stroke-width": 1.6 }));
    g.appendChild(svgEl("path", { d: "M-9 -11 h18 l-2.4 11 h-13.2z", class: fillCls }));
    g.appendChild(svgEl("path", { d: "M-8 -6.5 h16 M-7 -2.8 h14", class: "p6-st p6-s-on", "stroke-width": 1, opacity: 0.55 }));
    g.appendChild(svgEl("path", { d: "M-9 -11 h18 l-2.4 11 h-13.2z", class: `p6-st ${strokeCls}`, "stroke-width": 1.2 }));
    return g;
  }

  function buildPairedLaneSvg(laneKey, nameText, totalCount, commonCount, extraCount, extraLabel) {
    const isRp = laneKey === "rushproof";
    const tens = Math.floor(commonCount / 10);
    const rem = commonCount % 10;
    const totalCrates = tens + (rem > 0 ? 1 : 0);

    const svg = svgEl("svg", {
      viewBox: "0 0 160 156",
      class: "paired-lane-svg",
      role: "img",
      "aria-label": t("pairedLanesAria", {
        name: nameText,
        common: commonCount,
        tens,
        rem,
        extra: extraCount,
        total: totalCount,
      }),
    });

    const exitTxt = svgEl("text", { x: 158, y: 9, "text-anchor": "end", class: "p6-exit-label" });
    exitTxt.textContent = t("pairedLanesExit");
    svg.appendChild(exitTxt);

    const stage = svgEl("g", { transform: "translate(0 12)" });
    // Conveyor belt + 7 rollers
    stage.appendChild(svgEl("rect", { x: 0, y: 20, width: 143, height: 10, rx: 5, class: "p6-f-s3" }));
    for (let i = 0; i < 7; i++) {
      stage.appendChild(svgEl("circle", { cx: 10 + i * 20, cy: 25, r: 2, class: "p6-f-line", "data-roller": i }));
    }
    // Closed gate
    const gate = svgEl("g", { "aria-hidden": "true", "data-gate": "closed" });
    gate.appendChild(svgEl("rect", { x: 145, y: 8, width: 12, height: 26, rx: 2, class: "p6-f-s3" }));
    gate.appendChild(svgEl("rect", { x: 145.6, y: 8.6, width: 10.8, height: 24.8, rx: 1.6, class: "p6-st p6-s-ink", "stroke-width": 1.2 }));
    gate.appendChild(svgEl("path", { d: "M149.2 10 V32 M152.8 10 V32", class: "p6-st p6-s-line", "stroke-width": 1.1 }));
    gate.appendChild(svgEl("path", { d: "M145.6 21 H156.4", class: "p6-st p6-s-ink", "stroke-width": 1.2 }));
    stage.appendChild(gate);

    // Shelf baseline
    stage.appendChild(svgEl("path", { d: "M2 138 H158", class: "p6-st p6-s-line", "stroke-width": 2 }));

    // Common crates (staggered ~100ms + k*75ms, dur 620ms)
    for (let k = 0; k < totalCrates; k++) {
      const x = 10 + (k % 5) * 29;
      const y = 120 - Math.floor(k / 5) * 26;
      const isPartial = rem > 0 && k === totalCrates - 1;
      const posG = svgEl("g", { transform: `translate(${x} ${y})` });
      const animG = svgEl("g", {
        class: "paired-crate-anim",
        "data-crate": k,
        "data-block": isPartial ? "rem" : "ten",
      });
      setCssVar(animG, "--paired-delay", `${100 + k * 75}ms`);
      setCssVar(animG, "--paired-dx", `${-(x + 28)}px`);
      setCssVar(animG, "--paired-dy", `${4 - y}px`);
      animG.appendChild(buildCrateGroup(22, 16, 5, isPartial ? rem : 0));
      posG.appendChild(animG);
      stage.appendChild(posG);
    }

    // Exclusive frame + individual mini-baskets (staggered ~1650ms + j*110ms, dur 520ms -> ~2.94s total)
    const gap = extraCount > 8 ? Math.max(12, Math.floor(144 / extraCount)) : 18;
    const frameW = Math.min(152, Math.max(32, extraCount * gap + 8));
    const frameG = svgEl("g", { class: "paired-extra-frame-anim", "data-extra-frame": laneKey });
    setCssVar(frameG, "--paired-delay", "1550ms");
    if (isRp) {
      frameG.appendChild(svgEl("rect", { x: 4, y: 36, width: frameW, height: 26, rx: 6, class: "p6-st p6-s-b", "stroke-width": 1.3 }));
      frameG.appendChild(svgEl("rect", { x: 6.5, y: 38.5, width: frameW - 5, height: 21, rx: 4, class: "p6-st p6-s-b", "stroke-width": 1 }));
    } else {
      frameG.appendChild(svgEl("rect", { x: 4, y: 36, width: frameW, height: 26, rx: 6, class: "p6-st p6-s-ink", "stroke-width": 1.2, "stroke-dasharray": "3 2.5" }));
    }
    const exLabel = svgEl("text", { x: 4, y: 13, class: isRp ? "p6-ex-label p6-ex-label-rp" : "p6-ex-label" });
    exLabel.textContent = extraLabel;
    frameG.appendChild(exLabel);
    stage.appendChild(frameG);

    for (let j = 0; j < extraCount; j++) {
      const bx = 17 + j * gap;
      const posG = svgEl("g", { transform: `translate(${bx} 58)` });
      const animG = svgEl("g", { class: "paired-extra-anim", "data-extra": laneKey });
      setCssVar(animG, "--paired-delay", `${1650 + j * 110}ms`);
      setCssVar(animG, "--paired-dx", `${-(bx + 20)}px`);
      setCssVar(animG, "--paired-dy", "-28px");
      animG.appendChild(buildMiniBasketGroup(isRp));
      posG.appendChild(animG);
      stage.appendChild(posG);
    }

    svg.appendChild(stage);
    return svg;
  }

  function buildPairedLaneRow(laneKey, nameText, totalCount, commonCount, extraCount, extraLabelKey) {
    const row = document.createElement("div");
    row.className = "paired-lane";
    row.setAttribute("data-lane", laneKey);

    const head = document.createElement("div");
    head.className = "paired-lane-head";
    const nameEl = document.createElement("span");
    nameEl.className = "paired-lane-name";
    nameEl.textContent = nameText;
    const numEl = document.createElement("span");
    numEl.className = "paired-lane-num";
    numEl.textContent = String(totalCount);
    const unitEl = document.createElement("span");
    unitEl.className = "paired-lane-unit";
    unitEl.textContent = t("pairedLanesUnit");
    head.append(nameEl, numEl, unitEl);

    const extraLabel = t(extraLabelKey, { count: extraCount });
    const svg = buildPairedLaneSvg(laneKey, nameText, totalCount, commonCount, extraCount, extraLabel);
    row.append(head, svg);
    return row;
  }

  function renderPairedLanes() {
    const disc = ensurePairedLanesDisclosure();
    if (!disc) return;
    const container = $("paired-lanes");
    const summaryText = $("paired-lanes-summary-text");
    stopPairedMotion();
    if (activePolicyId !== "strict" || !pairedPlan) {
      disc.hidden = true;
      disc.open = false;
      if (container) container.replaceChildren();
      return;
    }
    disc.hidden = false;
    if (summaryText) summaryText.textContent = t("pairedLanesSummary");

    const { alternative: plan, fefo_orders: fefo, receipt } = pairedPlan;
    const common = plan.kept_fefo;
    const rpTotal = plan.orders;
    const fefoOnly = fefo - common;
    const rpOnly = rpTotal - common;
    const rem = common % 10;

    const heading = document.createElement("p");
    heading.id = "paired-lanes-heading";
    heading.className = "paired-lanes-heading";
    heading.textContent = t("pairedLanesHeading", { common });

    const grid = document.createElement("div");
    grid.className = "paired-lanes-grid";
    grid.append(
      buildPairedLaneRow("fefo", "FEFO", fefo, common, fefoOnly, "pairedLanesOnlyFefo"),
      buildPairedLaneRow("rushproof", "RushProof", rpTotal, common, rpOnly, "pairedLanesOnlyRp"),
    );

    const note = document.createElement("p");
    note.id = "paired-lanes-note";
    note.className = "paired-lanes-note";
    const inc = caseData && Array.isArray(caseData.policies)
      ? caseData.policies.find((p) => p.id === "inclusive")
      : null;
    const inclusiveActuallyTies = Boolean(inc && inc.rushproof === inc.fefo);
    const expiryText = formatPairedDate(receipt.expires_on, true);
    note.textContent = inclusiveActuallyTies
      ? t("pairedLanesNote", { rem, fefoOnly, rpOnly, expiry: expiryText, incRp: inc.rushproof })
      : t("pairedLanesNoteNoInc", { rem, fefoOnly, rpOnly, expiry: expiryText });

    container.replaceChildren(heading, grid, note);
  }

  function pairedOrderNodes(rows) {
    return rows.map(({ id, ship_by }) => {
      const item = document.createElement("span");
      item.className = "paired-restored-item";
      const dateEl = document.createElement("span");
      dateEl.className = "paired-restored-date";
      dateEl.textContent = formatPairedDate(ship_by);
      const code = document.createElement("code");
      code.className = "paired-order-code";
      code.textContent = id.slice(0, 8);
      code.title = id;
      item.append(dateEl, code);
      return item;
    });
  }

  function renderPlanEntry(panel) {
    const entry = $("plan-entry");
    if (!entry) return;
    const jump = $("paired-jump");
    entry.hidden = activePolicyId !== "strict";
    const ready = !entry.hidden && !panel.hidden && !!pairedPlan;
    if (ready) jump.setAttribute("href", "#paired-plan");
    else jump.removeAttribute("href");
    // Keep the retry button in the tab order while its own request is pending.
    const retry = $("paired-retry");
    const problem = !entry.hidden && !ready && !!receiptReason;
    const canRetry = problem && receiptReason === "unavailable";
    const transferFocus = !entry.hidden && retry && document.activeElement === retry && !canRetry;
    const shown = ready ? "paired-jump" : problem ? "paired-failed" : "paired-wait";
    const failedKey = receiptReason === "download" ? "downloadFailed" :
      canRetry ? (pairedPending ? "entryWait" : "entryUnavailable") : "entryFailed";
    const notice = $("paired-failed");
    if (problem) {
      entry.setAttribute("data-problem", receiptReason);
      notice.setAttribute("data-reason", receiptReason);
    } else {
      entry.removeAttribute("data-problem");
      notice.removeAttribute("data-reason");
    }
    for (const [id, key] of [["paired-jump","entryCompare"],["paired-wait","entryWait"],["paired-failed",failedKey]]) {
      const node = $(id);
      node.textContent = t(key);
      node.hidden = id !== shown;
      node.setAttribute("data-current", String(id === shown));
    }
    if (retry) {
      retry.hidden = !canRetry;
      retry.textContent = t("retryBtn");
      retry.setAttribute("aria-disabled", String(pairedPending));
    }
    if (transferFocus) {
      if (ready) {
        const control = jump.getClientRects?.().length ? jump : $("paired-heading");
        control.focus();
      } else if (problem) notice.focus();
    }
  }

  // Only this pinned receipt and snapshot support these two shipment and expiry dates.
  // Index, order and lot IDs come from alternative.allocations. Dates come from SCO.
  function renderLotSwitch(visible) {
    const box = $("paired-lot-switch");
    if (!box) return;
    box.hidden = true;
    if (!visible) {
      box.open = false;
      delete box.dataset.autoOpened;
      return;
    }
    box.setAttribute("data-reason", "trail-stale");
    if (PAIRED_RECEIPT_SHA256 !== "36e5f21192a9b6f3f89777fba04232ea284f73bae25289e7537c8bfea3f04e18" ||
        pairedPlan.snapshot_sha256 !== "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734") {
      box.open = false;
      return;
    }
    const rows = pairedPlan.alternative.allocations;
    const examples = [
      { id: "lot-first", row: rows[113], ship: "2026-12-13", expiry: "2027-01-04",
        order: "d83a06f7-8eab-4355-ba7e-ecbe4485a123", lot: "7c6c1fec-05e8-4c04-864c-c1be8d6d942e" },
      { id: "lot-next", row: rows[140], ship: "2026-12-14", expiry: "2027-01-14",
        order: "917afa56-cfd3-4259-81b5-6e661ead71fc", lot: "258f96f8-0007-4008-9ec4-00623a2778ea" },
    ];
    const days = (expiry, ship) => (Date.parse(expiry) - Date.parse(ship)) / 86400000;
    if (!examples.every(({ row, order, lot }) => row?.order_id === order && row.lot_id === lot)) return;
    const [first, next] = examples;
    const cutoff = pairedPlan.policy.minimum_days;
    if (days(first.expiry, next.ship) !== cutoff ||
        examples.some(({ ship, expiry }) => !(days(expiry, ship) > cutoff))) return;
    box.removeAttribute("data-reason");
    $("lot-question").textContent = t("lotQuestion", { ship: formatPairedDate(next.ship) });
    $("lot-reason").textContent = t("lotReason", {
      ship: formatPairedDate(next.ship), lot: first.lot.slice(0, 8),
      days: days(first.expiry, next.ship),
      min: cutoff,
    });
    for (const { id, row, ship, expiry } of examples) {
      $(id).textContent = t("lotExample", {
        state: t(row === first.row ? "lotValid" : "lotSwitch"),
        order: row.order_id.slice(0, 8), lot: row.lot_id.slice(0, 8), qty: row.quantity,
        ship: formatPairedDate(ship), expiry: formatPairedDate(expiry), days: days(expiry, ship),
      });
    }
    box.hidden = false;
    // Loaded open: the lot switch is part of the plan's explanation, not a second card to unfold.
    if (!box.dataset.autoOpened) { box.open = true; box.dataset.autoOpened = "1"; }
  }

  function renderPairedPlan() {
    const panel = $("paired-plan");
    panel.hidden = activePolicyId !== "strict" || !pairedPlan;
    // During an update, the previous HTML can still point at the old ZIP.
    const guide = $("native-guide");
    $("verify-link").hidden = panel.hidden || !guide;
    if (guide) {
      guide.hidden = panel.hidden;
      // Inside "Reproduce locally" the guide is the content itself: open, never a second fold.
      guide.open = !guide.hidden;
    }
    const orig = $("original-details");
    if (orig.dataset.paired !== String(!panel.hidden)) {
      orig.open = panel.hidden;
      orig.dataset.paired = String(!panel.hidden);
    }
    $("original-label").textContent = t(activePolicyId === "strict" ? "originalHeading" : "promisesHeading");
    renderPlanEntry(panel);
    renderSavedOrders();
    renderLotSwitch(!panel.hidden);
    if (panel.hidden) {
      stopPairedMotion();
      return;
    }

    const { alternative: plan, published_plan: before, fefo_orders: fefo } = pairedPlan;
    // Compare only after validating both plans against the same Strict case.
    $("promises-summary").textContent = t("promisesCompared", {
      original: fefo - before.kept_fefo,
      paired: fefo - plan.kept_fefo,
    });
    $("paired-title").textContent = t("pairedHeading", { orders: plan.orders });
    $("paired-preview").textContent = t("pairedPreview", {
      orderDelta: plan.orders - fefo,
      unmet: fefo - plan.kept_fefo,
      basketDelta: PAIRED_STRICT_BASKETS.delta,
      kept: plan.kept_fefo,
      fefo,
      risk: -plan.risk_delta_vs_fefo,
      // Periods by committed ship date on the pinned snapshot (salesOrders.csv, checked in
      // scripts/native_shortage_issue.py): +5 holds by Jan 25; due by Dec 20 the plan ships 71 of 77, FEFO 72.
      end: formatPairedDate(PAIRED_PERIODS.end), week: formatPairedDate(PAIRED_PERIODS.weekEnd),
      weekPlan: PAIRED_PERIODS.weekPlan, weekFefo: PAIRED_PERIODS.weekFefo,
    });
    renderPairedCondition();
    $("paired-outcome").textContent = t("pairedOutcome", {
      pairedOrders: plan.orders,
      pairedBaskets: PAIRED_STRICT_BASKETS.paired,
      fefoOrders: fefo,
      fefoBaskets: PAIRED_STRICT_BASKETS.fefo,
      kept: plan.kept_fefo,
      fefo,
      before: before.kept_fefo,
      risk: -plan.risk_delta_vs_fefo,
    });
    $("paired-restored-label").textContent = t("pairedRestored", { count: plan.restored_fefo.length });
    $("paired-restored").replaceChildren(...pairedOrderNodes(plan.restored_fefo));
    $("paired-replaced-label").textContent = t("pairedReplaced", { count: plan.replaced_from_published.length });
    $("paired-replaced").replaceChildren(...pairedOrderNodes(plan.replaced_from_published));
    $("paired-target").textContent = t("pairedTarget", {
      kept: plan.kept_fefo,
      protected: pairedPlan.protected_count,
    });
    const download = $("paired-download");
    download.textContent = pairedDownloadLabel();
    if (download.prepend) {
      const icon = svgEl("svg", {
        class: "ve-icon", viewBox: "0 0 24 24", "aria-hidden": "true", focusable: "false",
        fill: "none", stroke: "currentColor", "stroke-width": 1.8,
        "stroke-linecap": "round", "stroke-linejoin": "round"
      });
      icon.append(svgEl("path", { d: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5" }));
      download.prepend(icon);
    }
    renderPairedLanes();
    const stress = $("shipment-stress");
    renderReplayNotice();
    if (stress && stressCases) {
      try {
        if (window.renderShipmentStress(stress, locale, stressCases, pairedPlan.receipt) === false) {
          replayUnavailable(pairedPlan, "scenario rejected");
        }
      } catch {
        replayUnavailable(pairedPlan, "render error");
      }
    }
  }

  async function loadPairedPlan(data) {
    // A failed transfer may be retried. Rejected bytes must stay blocked.
    let failure = "unavailable";
    try {
      const response = await fetch("./receipts/paired-promises.json", {
        cache: "no-store", credentials: "omit", redirect: "error",
      });
      if (!response.ok) return;
      const pairedBytes = await response.arrayBuffer();
      // Unverifiable or different bytes keep the original receipt alone.
      failure = "unverified";
      if (await sha256Hex(pairedBytes) !== PAIRED_RECEIPT_SHA256) return;
      const candidate = JSON.parse(new TextDecoder().decode(pairedBytes));
      const reference = data.policies.find(({ id }) => id === "strict");
      const plan = candidate.alternative;
      const before = candidate.published_plan;
      const datePattern = /^\d{4}-\d{2}-\d{2}$/;
      const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
      const hasDates = (value) => Array.isArray(value) && value.length === 2 &&
        value.every(({ ship_by }) => datePattern.test(ship_by) && Number.isFinite(Date.parse(ship_by)));
      const hasOrders = (value) => hasDates(value) &&
        value.every(({ id }) => typeof id === "string" && uuidPattern.test(id));
      const swapsDistinct = (a, b) => {
        const rows = [...a, ...b];
        const ids = rows.map(({ id }) => id.toLowerCase());
        const keys = rows.map(({ id, ship_by }) => id.slice(0, 8).toLowerCase() + "|" + ship_by);
        return new Set(ids).size === ids.length && new Set(keys).size === keys.length;
      };
      if (caseData !== data || !reference || !plan || !before ||
          candidate.kind !== "rushproof_paired_promise_receipt_v1" ||
          candidate.case_id !== data.case_id || candidate.snapshot_sha256 !== data.snapshot_sha256 ||
          candidate.policy?.id !== "strict" || candidate.policy.accept_day_21 !== false ||
          candidate.policy.minimum_days !== reference.minimum_days ||
          candidate.physical_expiry_confirmed !== false || candidate.protected_count !== data.protected_count ||
          !["sku", "quantity", "available_on", "expires_on"].every((key) => candidate.receipt?.[key] === data.receipt[key]) ||
          candidate.fefo_orders !== reference.fefo || before.orders !== reference.rushproof ||
          before.kept_fefo !== reference.fefo - reference.fefo_only.length ||
          before.risk_delta_vs_fefo !== reference.risk_delta || plan.orders !== before.orders ||
          plan.kept_fefo !== before.kept_fefo + 2 || plan.kept_fefo > candidate.fefo_orders ||
          !Number.isInteger(plan.risk_delta_vs_fefo) || plan.risk_delta_vs_fefo >= before.risk_delta_vs_fefo ||
          plan.target_complete !== true || !hasOrders(plan.restored_fefo) || !hasOrders(plan.replaced_from_published) ||
          !swapsDistinct(plan.restored_fefo, plan.replaced_from_published)) return;
      // Bind both links to the exact verified bytes. Fetching again at click time
      // can save a different revision during a deployment. Provenance copies this URL.
      try {
        const blob = new Blob([pairedBytes], { type: "application/json" });
        pairedReceiptUrl = URL.createObjectURL(blob);
        // The summary can hash this same immutable Blob even under connect-src 'self'.
        $("paired-download").receiptSource = Object.freeze({ url: pairedReceiptUrl, blob });
        $("paired-download").setAttribute("href", pairedReceiptUrl);
      } catch {
        failure = "download";
        return;
      }
      receiptReason = null;
      pairedPlan = candidate;
      pairedPanel.removeAttribute("data-replay");
      pairedPanel.setAttribute("data-plan-sha", PAIRED_RECEIPT_SHA256);
      renderPairedPlan();
      revealPairedArrival?.();
      renderProvenance(data, data.policies.find(({ id }) => id === activePolicyId) || data.policies[0]);
      if (pairedPanel.open && activePolicyId === "strict") void loadRecordedLead(data);
      void loadStress(candidate);
    } catch {
      // The reference case remains available if its optional comparison cannot load.
    } finally {
      if (caseData === data) {
        if (!pairedPlan) receiptReason = failure;
        pairedPending = false;
        renderPlanEntry($("paired-plan"));
      }
    }
  }

  $("paired-retry")?.addEventListener("click", () => {
    if (pairedPending || receiptReason !== "unavailable" || !caseData || activePolicyId !== "strict") return;
    pairedPending = true;
    renderPlanEntry(pairedPanel);
    void loadPairedPlan(caseData);
  });

  function renderCase() {
    if (!caseData) return;
    $("status-card").hidden = true;
    $("demo-app").hidden = false;

    const policies = caseData.policies;
    const active = policies.find((p) => p.id === activePolicyId) || policies[0];
    activePolicyId = active.id;

    const r = caseData.receipt;
    $("sim-badge").textContent = t("simBadge");
    $("hero-heading").textContent = t("heroHeading");
    $("sim-notice").textContent = t("simNotice", {
      sku: r.sku,
      qty: r.quantity,
      expiry: new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" })
        .format(new Date(r.expires_on)),
    });

    renderTabs(policies);

    $("policy-panel").setAttribute("aria-labelledby", `tab-${active.id}`);
    const scoreCaption = $("score-caption");
    scoreCaption.hidden = active.id !== "strict";
    scoreCaption.textContent = scoreCaption.hidden ? policyShortName(active) : t("scoreCaption");
    $("label-rushproof").textContent = t(active.id === "strict" ? "labelRushProofStrict" : "labelRushProof");
    $("label-fefo").textContent = t("labelFefo");
    $("label-risk").textContent = t("labelRisk");
    $("unit-rushproof").textContent = t("unitOrders");
    $("unit-fefo").textContent = t("unitOrders");
    // Strict shows the original plan's risk delta. Naming it keeps it apart from the paired plan's figure nearby.
    $("unit-risk").textContent = t(active.id === "strict" ? "unitRiskStrict" : "unitRisk");

    $("val-rushproof").textContent = String(active.rushproof);
    $("val-fefo").textContent = String(active.fefo);
    $("val-risk").textContent = formatSigned(active.risk_delta);

    const fefoSorted = sortPromises(active.fefo_only);
    const rpSorted = sortPromises(active.rushproof_only);

    const takeawayKey = active.rushproof > active.fefo
      ? "takeawayGain"
      : (active.rushproof === active.fefo ? "takeawayTie" : "takeawayOther");
    $("policy-takeaway").textContent = t(active.id === "strict" ? takeawayKey + "Strict" : takeawayKey, {
      rp: active.rushproof,
      fefo: active.fefo,
      delta: formatSigned(active.risk_delta),
      prot: caseData.protected_count,
      rpOnly: rpSorted.length,
      fefoOnly: fefoSorted.length,
    });

    const dlLink = $("receipt-download");
    const activeReceipt = receiptLink(active);
    dlLink.href = activeReceipt.href;
    dlLink.download = activeReceipt.download;
    dlLink.textContent = activeReceipt.label;

    $("protected-note").textContent = t("protectedNote", { prot: caseData.protected_count });

    $("promises-heading").textContent = t(active.id === "strict" ? "originalHeading" : "promisesHeading");
    $("promises-summary").textContent = t("promisesSummary", { policy: policyShortName(active) });
    updateInclusiveExclusives(caseData, active);
    $("fefo-only-heading").textContent = t("fefoOnlyHeading", { count: fefoSorted.length });
    $("rp-only-heading").textContent = t("rpOnlyHeading", { count: rpSorted.length });

    const earlierNote = $("fefo-earlier-note");
    if (typeof active.earlier_fefo_only === "number" && active.earlier_fefo_only > 0) {
      earlierNote.textContent = t("earlierFefoNote", { count: active.earlier_fefo_only });
      earlierNote.hidden = false;
    } else {
      earlierNote.hidden = true;
    }

    renderPromiseList($("fefo-only-list"), fefoSorted);
    renderPromiseList($("rp-only-list"), rpSorted);

    $("details-summary").textContent = t("detailsSummary");
    $("prov-jump").textContent = t("provJump");
    $("verify-link").textContent = t("verifyLink");
    $("native-proof-link").textContent = t("nativeProofLink");
    renderSavedChecks();
    $("reproduce-label").textContent = ({"pt-BR":"Reproduzir no computador","es":"Reproducir en el equipo","zh-Hans":"在电脑上复现"})[locale] || "Reproduce locally";
    $("native-proof-heading").textContent = t("nativeProofHeading");
    $("native-proof-scope").textContent = t("nativeProofScope");
    if ($("native-guide")) {
      $("native-recount").textContent = t("nativeProofGuide");
      $("native-require").textContent = t("nativeRequire");
      $("native-steps").textContent = t("nativeSteps");
      $("native-result").textContent = t("nativeResult");
    }
    $("native-proof-install").textContent = t("nativeProofInstall");
    renderProvenance(caseData, active);
    renderPairedPlan();
  }

  function validateRecordedLead(context, data) {
    const lead = context?.native_lead;
    if (!context || !lead || typeof context !== "object" || typeof lead !== "object") return null;
    if (context.order_id !== data.case_id || context.order_id !== RECORDED_LEAD_PIN.order_id ||
        context.snapshot_sha256 !== data.snapshot_sha256 || context.snapshot_sha256 !== RECORDED_LEAD_PIN.snapshot_sha256 ||
        context.as_of !== data.as_of || context.as_of !== RECORDED_LEAD_PIN.as_of ||
        context.sku !== data.receipt.sku || context.sku !== RECORDED_LEAD_PIN.sku ||
        context.ship_by !== RECORDED_LEAD_PIN.ship_by ||
        context.expiry_cutoff_exclusive !== RECORDED_LEAD_PIN.expiry_cutoff_exclusive ||
        context.deficit_units !== RECORDED_LEAD_PIN.deficit_units ||
        lead.shipment_id !== RECORDED_LEAD_PIN.shipment_id ||
        lead.purchase_order_id !== RECORDED_LEAD_PIN.purchase_order_id ||
        lead.supplier_id !== RECORDED_LEAD_PIN.supplier_id ||
        lead.supplier_name !== RECORDED_LEAD_PIN.supplier_name ||
        lead.eta !== data.receipt.available_on || lead.eta !== RECORDED_LEAD_PIN.eta ||
        lead.quantity !== data.receipt.quantity || lead.quantity !== RECORDED_LEAD_PIN.quantity ||
        lead.shelf_life_verified !== RECORDED_LEAD_PIN.shelf_life_verified) {
      return null;
    }
    return lead;
  }

  async function loadRecordedLead(data) {
    if (leadRequested) return;
    leadRequested = true;
    try {
      const response = await fetch("./context.json", { cache: "no-store", credentials: "omit", redirect: "error" });
      if (!response.ok) return;
      const context = await response.json();
      if (caseData !== data) return;
      const lead = validateRecordedLead(context, data);
      if (!lead) return;
      recordedLead = lead;
      const policy = data.policies.find((entry) => entry.id === activePolicyId) || data.policies[0];
      renderProvenance(data, policy);
      renderPairedCondition();
    } catch {
      // Keep the provenance from case.json when the captured lead is unavailable.
    }
  }

  const disclosure = $("details-disclosure");
  const pairedPanel = $("paired-plan");

  // Keep native fragment history and modified clicks. Only a deliberate
  // activation of the shortcut opens the plan, never an incoming deep link.
  let pendingPlanFocus = null;
  function openPairedPlan(event, trigger) {
    const pairedJump = trigger || event.currentTarget || $("paired-jump");
    if (!event.isTrusted || event.defaultPrevented || event.button !== 0 ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
        pairedJump.getAttribute("href") !== "#paired-plan") return;

    // A quick Tab can precede the frame. Start native traversal at the
    // same summary either way, without swallowing Tab or refocusing later.
    pendingPlanFocus?.();
    function cancel() {
      window.removeEventListener?.("keydown", onTab);
      pendingPlanFocus = null;
    }
    function onTab(key) {
      if (key.key !== "Tab" || !key.isTrusted || key.isComposing) return;
      if (key.shiftKey || key.ctrlKey || key.metaKey || key.altKey || key.defaultPrevented) cancel();
      else transfer();
    }
    function transfer() {
      if (pendingPlanFocus !== cancel) return;
      cancel();
      if (event.defaultPrevented || location.hash !== "#paired-plan" ||
          activePolicyId !== "strict" || !pairedPlan || pairedPanel.hidden ||
          pairedJump.getAttribute("href") !== "#paired-plan") return;
      const summary = $("paired-heading");
      // A later focus change takes priority over this deferred action.
      if (!summary || ![document.body, pairedJump, pairedPanel, summary].includes(document.activeElement)) return;
      pairedPanel.open = true;
      summary.focus({ preventScroll: true });
    }
    pendingPlanFocus = cancel;
    window.addEventListener?.("keydown", onTab);
    window.requestAnimationFrame(transfer);
  }
  $("paired-jump")?.addEventListener("click", openPairedPlan);
  $("impact")?.addEventListener("click", (event) => {
    const link = event.target.closest('a[href="#paired-plan"]');
    if (link) openPairedPlan(event, link);
  });
  $("saved-to-orders")?.addEventListener("click", openPairedPlan);

  // The browser cannot reach a hidden fragment before its receipt arrives.
  // Only handle a fresh visit. Input or restored position takes precedence.
  function preparePairedArrival(retry = false) {
    if (location.hash !== "#paired-plan" ||
        window.performance?.getEntriesByType?.("navigation")[0]?.type !== "navigate" ||
        window.scrollY !== 0 || (document.activeElement !== document.body &&
          !(retry && document.activeElement === $("retry-btn")))) return null;

    const events = ["pointerdown", "wheel", "touchstart", "keydown", "focusin",
      "scroll", "hashchange", "popstate", "pagehide"];
    let armed = true;
    function cancel(event) {
      // A nested scroller can move during layout without moving the reader.
      if (event?.type === "scroll" && event.target !== event.currentTarget &&
          event.target !== document) return;
      armed = false;
      clearTimeout(deadline);
      for (const type of events) window.removeEventListener(type, cancel, true);
    }
    const deadline = setTimeout(cancel, 8000);
    for (const type of events) window.addEventListener(type, cancel, { capture: true, passive: true });

    return () => {
      if (!armed) return;
      window.requestAnimationFrame(() => {
        if (!armed) return;
        cancel();
        const heading = $("paired-heading");
        if (location.hash !== "#paired-plan" || window.scrollY !== 0 ||
            document.activeElement !== document.body || pairedPanel.open ||
            heading.closest("[hidden]")) return;
        if (retry) heading.focus({ preventScroll: true });
        const box = heading.getBoundingClientRect();
        if (box.top >= 0 && box.bottom <= window.innerHeight) return;
        // Align the container. Targeting the summary skips it on the next Tab in Chromium.
        pairedPanel.scrollIntoView({ block: "start", behavior: "instant" });
      });
    };
  }
  const entryHash = location.hash;
  let revealPairedArrival = preparePairedArrival();

  // The browser resolves the fragment before the plan and expiry table settle.
  // Keep the first SCO action visible only while the visitor has not taken over.
  function prepareNativeProofArrival(retry = false) {
    if (location.hash !== "#native-proof" || !window.ResizeObserver ||
        window.performance?.getEntriesByType?.("navigation")[0]?.type !== "navigate") return;
    const section = $("native-proof");
    const button = $("native-proof-heading") || $("sco-read") || section;
    const events = ["pointerdown", "wheel", "touchstart", "keydown", "focusin",
      "scroll", "hashchange", "popstate", "pagehide"];
    const app = $("demo-app");
    let expectedY = window.scrollY;
    let height = app.offsetHeight;
    function stop(event) {
      if (event?.type === "focusin" && event.target === section) {
        expectedY = window.scrollY;
        return;
      }
      // Scroll anchoring can move the document while a card above expands.
      if (event?.type === "scroll" && (event.target !== document ||
          window.scrollY === expectedY || app.offsetHeight !== height)) return;
      observer.disconnect();
      clearTimeout(deadline);
      for (const type of events) window.removeEventListener(type, stop, true);
    }
    const observer = new window.ResizeObserver(() => {
      if (location.hash !== "#native-proof") return stop();
      // The hidden retry control can retain focus until the next layout.
      if (retry && document.activeElement === $("retry-btn") && app.hidden) return;
      if (![document.body, section].includes(document.activeElement)) return stop();
      height = app.offsetHeight;
      expectedY = window.scrollY;
      const rect = button.getBoundingClientRect();
      const top = section.getBoundingClientRect().top;
      if (!rect.height) return;
      if (retry && document.activeElement !== section) section.focus({ preventScroll: true });
      if (top >= -1 && top <= 24 && rect.bottom <= window.innerHeight) return;
      section.scrollIntoView({ block: "start", behavior: "instant" });
      expectedY = window.scrollY;
    });
    const deadline = setTimeout(stop, 8000);
    for (const type of events) window.addEventListener(type, stop, { capture: true, passive: true });
    observer.observe(app);
  }
  prepareNativeProofArrival();

  disclosure.addEventListener("toggle", () => {
    if (disclosure.open && caseData) void loadRecordedLead(caseData);
  });
  // Reveal both lots only after a deliberate opening. Keep focus on the summary.
  const lotSwitch = $("paired-lot-switch");
  const lotQuestion = $("lot-question");
  let lotSwitchActivation = null;
  if (lotSwitch && lotQuestion) {
    lotQuestion.addEventListener("click", (event) => {
      lotSwitchActivation = event.isTrusted && !lotSwitch.open ? event : null;
    });
    lotSwitch.addEventListener("toggle", () => {
      if (!lotSwitch.open) {
        lotSwitchActivation = null;
        return;
      }
      const explicit = lotSwitchActivation && !lotSwitchActivation.defaultPrevented;
      lotSwitchActivation = null;
      if (!explicit || lotSwitch.hidden || !pairedPlan || activePolicyId !== "strict" || !pairedPanel.open) return;
      const bounds = lotSwitch.getBoundingClientRect?.();
      const height = typeof window === "undefined" ? 0 : window.innerHeight;
      if (bounds && height > 0 && bounds.height > 0 && (bounds.bottom > height || bounds.top < 0)) {
        lotSwitch.scrollIntoView?.({ block: "start", behavior: "instant" });
      }
    });
  }
  pairedPanel.addEventListener("toggle", () => {
    if (!pairedPanel.open) {
      stopPairedMotion();
      return;
    }
    if (activePolicyId !== "strict" || !caseData) return;
    // Keep the summary, download and condition together on short screens.
    // Move only on opening, never when the optional shipment response arrives.
    const outcome = $("paired-outcome").getBoundingClientRect?.();
    // Tab or Shift+Tab may have moved focus before the queued toggle runs.
    const active = document.activeElement;
    const heading = $("paired-heading");
    const atSummary = !active || active === heading || active === document.body;
    if (atSummary && outcome && outcome.bottom > window.innerHeight) {
      heading.scrollIntoView({ block: "start", behavior: "instant" });
    }
    void loadRecordedLead(caseData);
  });
  $("prov-jump").addEventListener("click", (event) => {
    event.preventDefault();
    disclosure.open = true;
    const summary = $("details-summary");
    summary.focus({ preventScroll: true });
    summary.scrollIntoView({ block: "start" });
  });

  async function loadCase() {
    renderStaticChrome();
    showState("loading");
    // Keep the URL alive for repeat downloads and back/forward cache restores.
    // The browser releases it on document destruction. A retry replaces it here.
    if (pairedReceiptUrl) URL.revokeObjectURL(pairedReceiptUrl);
    pairedReceiptUrl = null;
    delete $("paired-download").receiptSource;
    $("paired-download").removeAttribute("href");
    pairedPending = true;
    receiptReason = null;
    pairedPlan = null;
    pairedPanel.removeAttribute("data-plan-sha");
    pairedPanel.removeAttribute("data-replay");
    stressCases = null;
    if ($("shipment-stress")) $("shipment-stress").hidden = true;
    recordedLead = null;
    leadRequested = false;
    activeCase = null;
    caseRawBytes = null;
    inclusiveExclusivesVerified = null;
    stopInclusiveObserver();
    inclusiveExclusivesGen += 1;
    clearInclusiveExclusivesNote();
    try {
      const resp = await fetch("./case.json", { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      let json;
      if (typeof resp.arrayBuffer === "function") {
        caseRawBytes = await resp.arrayBuffer();
        json = JSON.parse(new TextDecoder().decode(caseRawBytes));
      } else {
        json = await resp.json();
      }
      const data = validateCasePayload(json);
      const token = await pinnedCase(caseRawBytes);
      const view = token ? previousView() : null;
      caseData = data;
      activePolicyId = view?.policy ?? "strict";
      // The language picker is already usable while the case is loading.
      if (!languageChosen && view && view.locale !== locale) {
        locale = view.locale;
        renderStaticChrome();
      }
      renderCase();
      activeCase = token;
      if (languageChosen) rememberView();
      void loadPairedPlan(caseData);
      if (scoState !== "ready" && token) void toggleSavedChecks();
      if (location.hash === "#details-disclosure") disclosure.open = true;
      if (disclosure.open) void loadRecordedLead(caseData);
    } catch (err) {
      activeCase = null;
      caseData = null;
      showState("error", err && err.message ? err.message : "fetch_failed");
    }
  }

  $("lang-select").addEventListener("change", (ev) => {
    const next = ev.target.value;
    if (Object.prototype.hasOwnProperty.call(COPY, next)) {
      locale = next;
      languageChosen = true;
      rememberView();
      renderStaticChrome();
      if (caseData) renderCase();
      else showState($("status-card").getAttribute("data-state") || "loading");
    }
  });

  $("sco-read")?.addEventListener("click", toggleSavedChecks);

  $("retry-btn").addEventListener("click", () => {
    if ($("status-card").getAttribute("data-state") !== "error") return;
    // The retry gesture cancelled the original arrival. Keep only the original
    // destination, and let any subsequent input cancel this attempt too.
    const resume = location.hash === entryHash && window.scrollY === 0;
    loadCase();
    if (resume) {
      revealPairedArrival = preparePairedArrival(true);
      prepareNativeProofArrival(true);
    }
  });

  loadCase();
})();
