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
      expiryJump: "Compare assumed arrival-lot expiry dates",
      pairedHeading: "Compare paired plan · {orders} orders",
      pairedPreview: "+{orderDelta} orders, +{basketDelta} physical baskets vs FEFO · {kept}/{fefo} FEFO promises · {risk} fewer at-risk component units",
      scoreCaption: "Original RushProof plan vs FEFO",
      pairedCondition: "Simulation. Expiry {expiry} not confirmed in SCO.",
      pairedConditionLead: "SCO shows {shipment} as shipped. Check the lot expiry on arrival.",
      pairedOutcome: "{pairedOrders} orders ({pairedBaskets} physical baskets) vs {fefoOrders} ({fefoBaskets}) in FEFO. {kept}/{fefo} FEFO promises kept ({before} in the original plan). {risk} fewer at-risk component units due by 31 Jan.",
      pairedRestored: "Back on plan",
      pairedReplaced: "Leave the original plan",
      pairedTarget: "The 22 Dec order stays covered. {lost} FEFO promises still fall outside this plan.",
      pairedDownload: "Download the paired-plan receipt (JSON)",
      loadingDetail: "Reading the frozen snapshot comparison from case.json.",
      errorTitle: "Could not load case.json",
      errorDetail: "No figures were substituted. Confirm case.json is served beside this page and retry.",
      retryBtn: "Try again",
      simBadge: "Read-only simulation · Verified SCO snapshot",
      heroHeading: "Guided receipt comparison",
      simNotice: "Same SCO snapshot and {qty} incoming {sku} units. Assumed expiry {expiry} awaits confirmation.",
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
      takeawayTie: "Equal volume ({rp} vs {fefo}, {delta} units at risk) still swaps {rpOnly} RushProof-only and {fefoOnly} FEFO-only promises while keeping {prot} orders from the initial plan covered.",
      takeawayOther: "RushProof: {rp} vs FEFO: {fefo} ({delta} units at risk) with {prot} orders from the initial plan still covered.",
      unitRiskStrict: "original plan vs FEFO",
      takeawayGainStrict: "Original plan: {rp} orders vs {fefo} with FEFO ({delta} units at risk), keeping all {prot} orders from the initial plan covered.",
      takeawayTieStrict: "Original plan: equal volume ({rp} vs {fefo}, {delta} units at risk) still swaps {rpOnly} RushProof-only and {fefoOnly} FEFO-only promises, keeping {prot} orders from the initial plan covered.",
      takeawayOtherStrict: "Original plan: {rp} vs FEFO: {fefo} ({delta} units at risk) with {prot} orders from the initial plan still covered.",
      downloadStrict: "Download original strict-plan receipt (JSON)",
      downloadInclusive: "Download inclusive-plan receipt (JSON)",
      protectedNote: "{prot} orders from the initial plan stay covered · hold stays until physical receiving confirms lot and expiry.",
      promisesHeading: "Exclusive promises by earliest ship-by date",
      promisesSummary: "Sorted earliest ship-by first so you can inspect which customer promises change under {policy}.",
      fefoOnlyHeading: "FEFO only ({count})",
      rpOnlyHeading: "RushProof only ({count})",
      earlierFefoNote: "Earliest exclusive promises: {count} FEFO-only order(s) ship earlier than the RushProof-only set.",
      emptyList: "No exclusive orders for this side.",
      detailsSummary: "Snapshot provenance & receipt verification",
      provJump: "Where each number comes from",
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
      verifyLink: "Rebuild and verify the receipts",
      nativeProofLink: "Local SCO checks for suppliers, lots and humidity",
      nativeProofHeading: "Run the checks in your local SCO",
      nativeProofScope: "This demo replays a frozen snapshot. Incoming lot expiry still needs physical confirmation.",
      nativeProofSupplier: "Suppliers. Open the warehouse dashboard to compare the SCO KPI, IRIS BI pivot and direct SQL.",
      nativeProofLot: "Stock lot. In Guided case, use Recheck lot in SCO for a lot already in stock. Check the incoming shipment separately at receiving.",
      nativeProofHumidity: "Warehouse humidity. Open the regional weather advisory as a prompt to check the indoor sensor.",
      nativeProofInstall: "v1.1.0 release: one-click install of the original plan, keeping 121/126 FEFO promises",
    }),
    "pt-BR": Object.freeze({
      docTitle: "RushProof — Comparação Somente Leitura de Políticas SCO",
      skipLink: "Ir para a comparação de políticas",
      brandSub: "Triagem de Expedição SCO · Demo Somente Leitura",
      langLabel: "Idioma",
      loadingTitle: "Carregando caso SCO verificado…",
      expiryJump: "Comparar hipóteses de validade do lote",
      pairedHeading: "Comparar plano pareado · {orders} pedidos",
      pairedPreview: "+{orderDelta} pedidos, +{basketDelta} cestas físicas vs FEFO · {kept}/{fefo} promessas FEFO · {risk} unidades de componentes a menos em risco",
      scoreCaption: "Plano RushProof original frente ao FEFO",
      pairedCondition: "Simulação. Validade {expiry} não confirmada.",
      pairedConditionLead: "O SCO registra o envio {shipment}. Confira a validade na chegada.",
      pairedOutcome: "{pairedOrders} pedidos ({pairedBaskets} cestas físicas) vs {fefoOrders} ({fefoBaskets}) no FEFO. {kept}/{fefo} promessas FEFO mantidas ({before} no plano original). {risk} unidades de componentes a menos em risco até 31/01.",
      pairedRestored: "Voltam ao plano",
      pairedReplaced: "Saem do plano original",
      pairedTarget: "O pedido de 22/12 continua coberto. {lost} promessas do FEFO ainda ficam de fora.",
      pairedDownload: "Baixar o recibo do plano pareado (JSON)",
      loadingDetail: "Lendo a comparação congelada em case.json.",
      errorTitle: "Não foi possível carregar case.json",
      errorDetail: "Nenhum número foi substituído. Verifique se case.json está disponível ao lado desta página e tente novamente.",
      retryBtn: "Tentar novamente",
      simBadge: "Simulação somente leitura · Snapshot SCO verificado",
      heroHeading: "Comparação do recebimento guiado",
      simNotice: "Mesma base SCO e remessa de {qty} unidades de {sku}. Validade de {expiry} a confirmar.",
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
      takeawayTie: "Empate em volume ({rp} vs {fefo}, {delta} unidades em risco) ainda troca {rpOnly} promessas exclusivas do RushProof por {fefoOnly} do FEFO, mantendo os {prot} pedidos do plano inicial.",
      takeawayOther: "RushProof: {rp} vs FEFO: {fefo} ({delta} unidades em risco) com os {prot} pedidos do plano inicial preservados.",
      unitRiskStrict: "plano original vs FEFO",
      takeawayGainStrict: "Plano original: {rp} pedidos contra {fefo} do FEFO ({delta} unidades em risco), preservando os {prot} pedidos já cobertos pelo plano inicial.",
      takeawayTieStrict: "Plano original: empate em volume ({rp} vs {fefo}, {delta} unidades em risco) ainda troca {rpOnly} promessas exclusivas do RushProof por {fefoOnly} do FEFO, mantendo os {prot} pedidos do plano inicial.",
      takeawayOtherStrict: "Plano original: {rp} vs FEFO: {fefo} ({delta} unidades em risco) com os {prot} pedidos do plano inicial preservados.",
      downloadStrict: "Baixar recibo do plano estrito original (JSON)",
      downloadInclusive: "Baixar recibo do plano inclusivo (JSON)",
      protectedNote: "{prot} pedidos do plano inicial preservados · retenção mantida até o recebimento físico confirmar lote e validade.",
      promisesHeading: "Promessas exclusivas por data mais cedo",
      promisesSummary: "Ordenadas pela menor data de envio para mostrar quais promessas mudam na política {policy}.",
      fefoOnlyHeading: "Somente FEFO ({count})",
      rpOnlyHeading: "Somente RushProof ({count})",
      earlierFefoNote: "O FEFO cobre {count} pedidos com prazo anterior ao primeiro pedido exclusivo do RushProof.",
      emptyList: "Nenhum pedido exclusivo neste lado.",
      detailsSummary: "Proveniência do snapshot e verificação do recibo",
      provJump: "De onde vem cada número",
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
      verifyLink: "Reconstruir e verificar os recibos",
      nativeProofLink: "Verificações no SCO local: fornecedores, lotes e umidade",
      nativeProofHeading: "Execute as verificações no seu SCO local",
      nativeProofScope: "Esta demo reproduz um snapshot congelado. A validade do lote da remessa ainda exige confirmação física.",
      nativeProofSupplier: "Fornecedores. Abra o painel do armazém para comparar o indicador SCO, a tabela dinâmica do IRIS BI e o SQL direto.",
      nativeProofLot: "Lote em estoque. No caso guiado, escolha conferir novamente no SCO para um lote já em estoque. Confira a remessa separadamente na chegada.",
      nativeProofHumidity: "Umidade do armazém. Abra o alerta meteorológico regional para saber quando conferir o sensor interno.",
      nativeProofInstall: "Versão v1.1.0: instalação em um clique do plano original, que mantém 121/126 promessas FEFO",
    }),
    es: Object.freeze({
      docTitle: "RushProof — Comparación de Políticas SCO (Solo Lectura)",
      skipLink: "Ir a la comparación de políticas",
      brandSub: "Triaje de Despacho SCO · Demo Solo Lectura",
      langLabel: "Idioma",
      loadingTitle: "Cargando caso SCO verificado…",
      expiryJump: "Comparar supuestos de caducidad del lote",
      pairedHeading: "Comparar plan pareado · {orders} pedidos",
      pairedPreview: "+{orderDelta} pedidos, +{basketDelta} cestas físicas vs FEFO · {kept}/{fefo} promesas FEFO · {risk} unidades de componentes menos en riesgo",
      scoreCaption: "Plan RushProof original frente a FEFO",
      pairedCondition: "Simulación. Caducidad {expiry} no confirmada en SCO.",
      pairedConditionLead: "SCO registra el envío {shipment}. Revise la caducidad al recibirlo.",
      pairedOutcome: "{pairedOrders} pedidos ({pairedBaskets} cestas físicas) vs {fefoOrders} ({fefoBaskets}) en FEFO. {kept}/{fefo} compromisos FEFO mantenidos ({before} en el plan original). {risk} unidades de componentes menos en riesgo hasta el 31/01.",
      pairedRestored: "Vuelven al plan",
      pairedReplaced: "Salen del plan original",
      pairedTarget: "El pedido del 22/12 sigue cubierto. {lost} compromisos FEFO aún quedan fuera.",
      pairedDownload: "Descargar el recibo del plan pareado (JSON)",
      loadingDetail: "Leyendo la comparación congelada desde case.json.",
      errorTitle: "No se pudo cargar case.json",
      errorDetail: "No se sustituyó ningún dato. Verifique que case.json esté servido junto a esta página e intente de nuevo.",
      retryBtn: "Intentar de nuevo",
      simBadge: "Simulación de solo lectura · Instantánea SCO verificada",
      heroHeading: "Comparación de recepción guiada",
      simNotice: "Misma base SCO y envío de {qty} unidades de {sku}. Caducidad del {expiry} por confirmar.",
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
      takeawayTie: "Un empate en volumen ({rp} vs {fefo}, {delta} unidades en riesgo) sigue cambiando {rpOnly} promesas exclusivas de RushProof por {fefoOnly} de FEFO, conservando los {prot} pedidos del plan inicial.",
      takeawayOther: "RushProof: {rp} vs FEFO: {fefo} ({delta} unidades en riesgo) con los {prot} pedidos del plan inicial protegidos.",
      unitRiskStrict: "plan original vs FEFO",
      takeawayGainStrict: "Plan original: {rp} pedidos frente a {fefo} con FEFO ({delta} unidades en riesgo), preservando los {prot} pedidos del plan inicial.",
      takeawayTieStrict: "Plan original: empate en volumen ({rp} vs {fefo}, {delta} unidades en riesgo) que sigue cambiando {rpOnly} promesas exclusivas de RushProof por {fefoOnly} de FEFO, conservando los {prot} pedidos del plan inicial.",
      takeawayOtherStrict: "Plan original: {rp} vs FEFO: {fefo} ({delta} unidades en riesgo) con los {prot} pedidos del plan inicial protegidos.",
      downloadStrict: "Descargar recibo del plan estricto original (JSON)",
      downloadInclusive: "Descargar recibo del plan inclusivo (JSON)",
      protectedNote: "{prot} pedidos del plan inicial protegidos · retención vigente hasta confirmar lote y caducidad en recepción.",
      promisesHeading: "Promesas exclusivas por fecha más temprana",
      promisesSummary: "Ordenadas por fecha de envío más próxima para ver qué promesas cambian bajo {policy}.",
      fefoOnlyHeading: "Solo FEFO ({count})",
      rpOnlyHeading: "Solo RushProof ({count})",
      earlierFefoNote: "Promesas más tempranas: {count} pedido(s) exclusivos de FEFO salen antes que el grupo exclusivo de RushProof.",
      emptyList: "Sin pedidos exclusivos en este lado.",
      detailsSummary: "Procedencia de la instantánea y verificación del recibo",
      provJump: "De dónde sale cada número",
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
      verifyLink: "Reconstruir y verificar los comprobantes",
      nativeProofLink: "Comprobaciones en SCO local: proveedores, lotes y humedad",
      nativeProofHeading: "Ejecute las comprobaciones en su SCO local",
      nativeProofScope: "Esta demo reproduce una instantánea congelada. La caducidad del lote entrante aún requiere confirmación física.",
      nativeProofSupplier: "Proveedores. Abra el panel del almacén para comparar el KPI de SCO, la tabla dinámica de IRIS BI y el SQL directo.",
      nativeProofLot: "Lote en almacén. En el caso guiado, vuelva a comprobar en SCO un lote ya en almacén. Compruebe el envío por separado al recibirlo.",
      nativeProofHumidity: "Humedad del almacén. Abra el aviso meteorológico regional para saber cuándo comprobar el sensor interior.",
      nativeProofInstall: "Versión v1.1.0: instalación en un clic del plan original, que mantiene 121/126 promesas FEFO",
    }),
    "zh-Hans": Object.freeze({
      docTitle: "RushProof — SCO 策略只读对比演示",
      skipLink: "跳转到策略对比",
      brandSub: "SCO 发货分诊 · 评委只读演示",
      langLabel: "语言",
      loadingTitle: "正在加载已验证的 SCO 案例…",
      expiryJump: "比较批次有效期假设",
      pairedHeading: "比较配对方案 · {orders} 笔订单齐套",
      pairedPreview: "较 FEFO +{orderDelta} 笔订单、+{basketDelta} 个实体礼篮 · 保留 {kept}/{fefo} 项 FEFO 承诺 · 少 {risk} 件风险组件",
      scoreCaption: "RushProof 原方案与 FEFO 对比",
      pairedCondition: "模拟。假设到货批次有效期为 {expiry}，SCO 尚未确认。",
      pairedConditionLead: "SCO 显示运单 {shipment} 已发货。到货时请核对批次有效期。",
      pairedOutcome: "{pairedOrders} 笔订单（{pairedBaskets} 个实体礼篮）对比 FEFO {fefoOrders} 笔（{fefoBaskets} 个）。保留 {kept}/{fefo} 项 FEFO 承诺（原方案 {before} 项），截至 1 月 31 日少 {risk} 件风险组件。",
      pairedRestored: "恢复到计划",
      pairedReplaced: "移出原计划",
      pairedTarget: "12 月 22 日的订单仍可齐套。另有 {lost} 笔 FEFO 承诺未纳入此方案。",
      pairedDownload: "下载配对方案回执（JSON）",
      loadingDetail: "正在从 case.json 读取冻结快照对比数据。",
      errorTitle: "无法加载 case.json",
      errorDetail: "未以固定数字替代。请确认 case.json 与本页位于同一目录后重试。",
      retryBtn: "重试",
      simBadge: "只读模拟 · 已验证 SCO 快照",
      heroHeading: "引导收货方案对比",
      simNotice: "使用同一份 SCO 快照，来货为 {qty} 件 {sku}。{expiry} 的有效期尚未确认。",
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
      takeawayTie: "总量持平（{rp} 对 {fefo}，风险件数 {delta}）仍会互换 {rpOnly} 笔 RushProof 独有承诺与 {fefoOnly} 笔 FEFO 独有承诺，同时保留初始方案覆盖的 {prot} 笔订单。",
      takeawayOther: "RushProof：{rp} 对 FEFO：{fefo}（风险件数 {delta}），保留初始方案覆盖的 {prot} 笔订单。",
      unitRiskStrict: "原方案较 FEFO",
      takeawayGainStrict: "原方案：完成 {rp} 笔订单，FEFO 完成 {fefo} 笔（风险件数 {delta}），同时保留初始方案覆盖的全部 {prot} 笔订单。",
      takeawayTieStrict: "原方案：总量持平（{rp} 对 {fefo}，风险件数 {delta}）仍会互换 {rpOnly} 笔 RushProof 独有承诺与 {fefoOnly} 笔 FEFO 独有承诺，同时保留初始方案覆盖的 {prot} 笔订单。",
      takeawayOtherStrict: "原方案：{rp} 对 FEFO：{fefo}（风险件数 {delta}），保留初始方案覆盖的 {prot} 笔订单。",
      downloadStrict: "下载原严格规则方案回执（JSON）",
      downloadInclusive: "下载包含边界日方案回执（JSON）",
      protectedNote: "保留初始方案覆盖的 {prot} 笔订单 · 在收货处核实批次与效期前保持暂扣。",
      promisesHeading: "按最早发货日排序的独有承诺",
      promisesSummary: "按最早发货日升序排列，直观查看 {policy} 策略下哪些客户承诺发生变化。",
      fefoOnlyHeading: "仅 FEFO 覆盖（{count}）",
      rpOnlyHeading: "仅 RushProof 覆盖（{count}）",
      earlierFefoNote: "更早承诺提示：有 {count} 笔仅 FEFO 覆盖的订单发货日早于 RushProof 独有集合。",
      emptyList: "该侧无独有订单。",
      detailsSummary: "快照溯源与回执核验",
      provJump: "各数字的来源",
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
      verifyLink: "重新生成并验证凭证",
      nativeProofLink: "本地 SCO 核查：供应商、批次和湿度",
      nativeProofHeading: "在本地 SCO 中运行检查",
      nativeProofScope: "本演示回放冻结快照。到货批次的有效期仍需现场确认。",
      nativeProofSupplier: "供应商。打开仓库仪表板，对照 SCO 指标、IRIS BI 透视表和直接 SQL 查询。",
      nativeProofLot: "库存批次。在引导案例中使用 SCO 重新核查已入库的批次。来货批次需在收货时另行检查。",
      nativeProofHumidity: "仓库湿度。查看区域天气预警，决定何时检查室内传感器。",
      nativeProofInstall: "v1.1.0 版本：一键安装原方案，保留 121/126 项 FEFO 承诺",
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
  let caseData = null;
  let activePolicyId = "strict";
  let pairedPlan = null;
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
  async function loadStress(candidate) {
    try {
      if (typeof window.renderShipmentStress !== "function" || pairedPlan !== candidate) return;
      const response = await fetch("./stress.json", { cache: "no-store", credentials: "omit", redirect: "error" });
      if (!response.ok) return;
      const bytes = await response.arrayBuffer();
      if (await sha256Hex(bytes) !== "ee30d0677c248261c81f21052f82ca7c196ee93a03f310ab98bb5566d1056b04" ||
          pairedPlan !== candidate) return;
      stressCases = JSON.parse(new TextDecoder().decode(bytes));
      renderPairedPlan();
    } catch {
      // A stale or unavailable optional replay must not block the original proof.
    }
  }
  let recordedLead = null;
  let leadRequested = false;

  const $ = (id) => document.getElementById(id);

  function t(key, vars) {
    const dict = COPY[locale] || COPY.en;
    const tpl = dict[key] || COPY.en[key] || key;
    return vars ? String(tpl).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : tpl;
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
    if (data.policies.map((policy) => policy?.id).join(",") !== "strict,inclusive") {
      throw new Error("Expected strict and inclusive policies");
    }
    for (const p of data.policies) {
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
        href: paired.getAttribute("href"), download: paired.getAttribute("download"), label: t("pairedDownload"),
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

  function formatPairedDate(iso, withYear = false) {
    return new Intl.DateTimeFormat(locale, {
      day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC",
    }).format(new Date(iso));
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

  function renderPairedPlan() {
    const panel = $("paired-plan");
    panel.hidden = activePolicyId !== "strict" || !pairedPlan;
    if (panel.hidden) return;

    const { alternative: plan, published_plan: before, fefo_orders: fefo } = pairedPlan;
    const dates = (rows) => rows.map(({ ship_by }) => formatPairedDate(ship_by)).join(" · ");
    $("paired-title").textContent = t("pairedHeading", { orders: plan.orders });
    $("paired-preview").textContent = t("pairedPreview", {
      orderDelta: plan.orders - fefo,
      basketDelta: PAIRED_STRICT_BASKETS.delta,
      kept: plan.kept_fefo,
      fefo,
      risk: -plan.risk_delta_vs_fefo,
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
    $("paired-restored-label").textContent = t("pairedRestored");
    const restoredEl = $("paired-restored");
    restoredEl.textContent = "";
    const restoredNodes = plan.restored_fefo.map(({ id, ship_by }) => {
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
    restoredEl.replaceChildren(...restoredNodes);
    $("paired-replaced-label").textContent = t("pairedReplaced");
    $("paired-replaced").textContent = dates(plan.replaced_from_published);
    $("paired-target").textContent = t("pairedTarget", { lost: fefo - plan.kept_fefo });
    $("paired-download").textContent = t("pairedDownload");
    const stress = $("shipment-stress");
    if (stress && stressCases) window.renderShipmentStress(stress, locale, stressCases);
  }

  async function loadPairedPlan(data) {
    try {
      const response = await fetch("./receipts/paired-promises.json", {
        cache: "no-store", credentials: "omit", redirect: "error",
      });
      if (!response.ok) return;
      const pairedBytes = await response.arrayBuffer();
      // Unverifiable or different bytes keep the original receipt alone.
      if (await sha256Hex(pairedBytes) !== PAIRED_RECEIPT_SHA256) return;
      const candidate = JSON.parse(new TextDecoder().decode(pairedBytes));
      const reference = data.policies.find(({ id }) => id === "strict");
      const plan = candidate.alternative;
      const before = candidate.published_plan;
      const datePattern = /^\d{4}-\d{2}-\d{2}$/;
      const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
      const hasDates = (value) => Array.isArray(value) && value.length === 2 &&
        value.every(({ ship_by }) => datePattern.test(ship_by) && Number.isFinite(Date.parse(ship_by)));
      const hasRestored = (value) => hasDates(value) &&
        value.every(({ id }) => typeof id === "string" && uuidPattern.test(id));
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
          plan.target_complete !== true || !hasRestored(plan.restored_fefo) || !hasDates(plan.replaced_from_published)) return;
      pairedPlan = candidate;
      renderPairedPlan();
      renderProvenance(data, data.policies.find(({ id }) => id === activePolicyId) || data.policies[0]);
      if (pairedPanel.open && activePolicyId === "strict") void loadRecordedLead(data);
      void loadStress(candidate);
    } catch {
      // The reference case remains available if its optional comparison cannot load.
    }
  }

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

    $("promises-heading").textContent = t("promisesHeading");
    $("promises-summary").textContent = t("promisesSummary", { policy: policyShortName(active) });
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
    $("native-proof-heading").textContent = t("nativeProofHeading");
    $("native-proof-scope").textContent = t("nativeProofScope");
    $("native-proof-supplier").textContent = t("nativeProofSupplier");
    $("native-proof-lot").textContent = t("nativeProofLot");
    $("native-proof-humidity").textContent = t("nativeProofHumidity");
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
  disclosure.addEventListener("toggle", () => {
    if (disclosure.open && caseData) void loadRecordedLead(caseData);
  });
  pairedPanel.addEventListener("toggle", () => {
    if (!pairedPanel.open || activePolicyId !== "strict" || !caseData) return;
    // Keep the summary, download and condition together on short screens.
    // Move only on opening, never when the optional shipment response arrives.
    const outcome = $("paired-outcome").getBoundingClientRect?.();
    if (outcome && outcome.bottom > window.innerHeight) {
      $("paired-heading").scrollIntoView({ block: "start", behavior: "instant" });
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
    pairedPlan = null;
    stressCases = null;
    if ($("shipment-stress")) $("shipment-stress").hidden = true;
    recordedLead = null;
    leadRequested = false;
    try {
      const resp = await fetch("./case.json", { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = await resp.json();
      caseData = validateCasePayload(json);
      activePolicyId = caseData.policies.some((p) => p.id === "strict")
        ? "strict"
        : caseData.policies[0].id;
      renderCase();
      void loadPairedPlan(caseData);
      if (location.hash === "#details-disclosure") disclosure.open = true;
      if (disclosure.open) void loadRecordedLead(caseData);
    } catch (err) {
      caseData = null;
      showState("error", err && err.message ? err.message : "fetch_failed");
    }
  }

  $("lang-select").addEventListener("change", (ev) => {
    const next = ev.target.value;
    if (Object.prototype.hasOwnProperty.call(COPY, next)) {
      locale = next;
      renderStaticChrome();
      if (caseData) renderCase();
      else showState($("status-card").getAttribute("data-state") || "loading");
    }
  });

  $("retry-btn").addEventListener("click", () => {
    loadCase();
  });

  loadCase();
})();
